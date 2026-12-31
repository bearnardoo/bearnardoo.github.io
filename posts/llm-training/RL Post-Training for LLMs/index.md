---
layout: post
title: "RL Post-Training for LLMs (Part 1)"
subtitle: "The Theory Behind Policy Gradients, PPO, DPO, GRPO, and AI Feedback"
description: "Part 1 of the RL post-training series: the theory and intuition behind sampled trajectories, REINFORCE, TRPO, PPO, DPO, GRPO, process reward models, and RLAIF."
date: 2026-12-27
topic: llm-training
topic_label: "LLM Training"
---


Supervised Fine-Tuning (SFT) teaches a language model what good responses look like based on input-output pairs, but it has a ceiling: the model only imitates static demonstrations included in the dataset. To push an LLM's capabilities further (making it follow nuanced instructions, reason through multi-step problems like math, or stay within safety boundaries), we need something that lets the model go beyond imitating static knowledge and explore different solutions and intermediate steps. For such tasks, reinforcement learning (RL) is a natural fit.

In **Part 1** of this series, we'll focus on the theory behind RL in LLMs: why each algorithm exists, what every term in the math actually does, and how each new RL algorithm evolved to fix the bottlenecks of the previous one. In **Part 2**, we'll look at real-world examples of data, rollouts, and training runs.
{: .key}

Back in college, I got really interested in reinforcement learning. I remember reading Sutton and Barto's book and being amazed at how intuitive the concepts were to grasp mentally and map to the real world (reinforcing good behavior, discouraging wrong behavior), yet how hard it was to follow the math behind those algorithms. In this post, I'll try to explain the meaning behind each equation so it feels more intuitive. Back then, I learned RL in the context of autonomous agents playing video games (as many people did, I'd guess). So before diving into any equations, it helps to look at the big picture of RL and how it translates into the LLM world (the language of next-token prediction), making these concepts much easier to follow.

## The RL loop for LLMs

At a high level, every online RL post-training setup follows pretty much the same five-step loop:

1. **Task / Prompt:** Sample a prompt or problem $x$ from the training dataset (a math question, a coding challenge, or an open-ended user request).
2. **Policy rollout:** The LLM being trained, called the **policy** $\pi_\theta$, generates one or more candidate completions (called **rollouts**).
3. **Verifier / Reward:** A **verifier** (unit tests, a math checker) or a **reward model** scores each completion, telling us how good or bad the outcome was.
4. **Trainer update:** The **trainer** computes a loss from those scores and updates the model's weights $\theta$ so tokens that led to good outcomes become more likely and bad ones become less likely.
5. **Loop again:** With the updated policy, generate fresh rollouts on the next batch of tasks and repeat.

Everything in the rest of this post (REINFORCE, TRPO, PPO, GRPO, PRMs, and RLAIF) is just a different way of implementing steps 2, 3, and 4 (how rollouts are sampled, how they're scored, and how weights are updated) without breaking the model along the way. In the end, we're just reinforcing the right behavior (the one that earned a high reward) and discouraging the wrong behavior (the one that led to a poor reward). From that perspective it sounds simple, though the math underneath has a few more nuances than that :)

## How an LLM becomes an RL agent

In classic RL, an agent sits in an environment, observes a **state** $s_t$, picks an **action** $a_t$ according to its **policy** $\pi_\theta(a \mid s)$, and repeats until the episode ends. That sequence of states and actions is called a **trajectory**.

For an LLM, generating a single completion is that exact loop:

- **Initial state ($s_1$):** The input prompt $x$.
- **Action ($a_t = y_t$):** A single token sampled from the model's vocabulary distribution $\pi_\theta(\cdot \mid x, y_{<t})$ using decoding settings like temperature or top-$p$.
- **State at step $t$ ($s_t = (x, y_{<t})$):** The prompt plus every token generated so far.
- **Sampled trajectory ($\tau$):** The full prompt-and-completion sequence $(x, y_1, y_2, \dots, y_T)$ rolled out until `<EOS>` (or max length), paired with its reward.

![What Is a Sampled Trajectory for an LLM?](images/01-llm-sampled-trajectory.png)

Because these completions are generated live from the model's current probability distribution rather than read from a static dataset, they are called **sampled trajectories** (or rollouts). Every RL post-training algorithm is, at its core, a rule for looking at those sampled trajectories and nudging the weights $\theta$ so good tokens become more likely and bad tokens become less likely.

## Policy gradients: REINFORCE and the collapse problem

The simplest way to train a policy $\pi_\theta$ is **REINFORCE**. You sample trajectories, score them, and update the weights with gradient ascent:

$$\theta_{\text{new}} = \theta_{\text{old}} + \alpha \nabla_\theta J(\theta)$$

Here, $\theta_{\text{old}}$ and $\theta_{\text{new}}$ are the model weights before and after the step, $\alpha$ is the learning rate (step size), and $J(\theta)$ is the **expected reward**:

$$J(\theta) = \mathbb{E}_{x \sim \mathcal{D},\, y \sim \pi_\theta(\cdot \mid x)} \left[ R(x, y) \right]$$

In plain terms, $J(\theta)$ is the average score $R(x, y)$ you expect your model to earn if you sample prompts $x$ from your dataset $\mathcal{D}$ and let the current policy $\pi_\theta$ generate completions $y$. Its gradient $\nabla_\theta J(\theta)$ points in the direction that adjusts the weights $\theta$ to make high-reward token sequences more probable.

In practice, REINFORCE works poorly on large models for two reasons:

- **Policy collapse:** If a gradient step $\alpha \nabla_\theta J(\theta)$ is too large, the weights might end up into a bad region of parameter space where the model starts outputting garbage.
- **Irreversible degradation:** Unlike supervised learning on a fixed dataset, RL collects new training data using the *current* policy. Once a bad update breaks the policy, the model samples broken trajectories, which produce even worse updates and it rarely recovers.

To keep RL stable, we need a way to stop the policy from changing too much in a single update. In other words, we want to update the LLM's weights so it picks higher-reward actions, but not so aggressively that it ends up in a bad spot.

## TRPO: putting a hard cap on policy updates

**Trust Region Policy Optimization (TRPO)** solved policy collapse by adding a hard constraint: maximize expected reward, *but* never let the new policy $\pi_\theta$ drift too far from the old policy $\pi_{\theta_{\text{old}}}$ that generated the trajectories.

Here is the full TRPO objective:

$$\max_\theta \mathbb{E}_{(x, y) \sim \pi_{\theta_{\text{old}}}} \left[ \sum_{t=1}^{|y|} \frac{\pi_\theta(y_t \mid x, y_{<t})}{\pi_{\theta_{\text{old}}}(y_t \mid x, y_{<t})} \hat{A}_t \right]$$

$$\text{subject to } \mathbb{E}_{x \sim \mathcal{D}} \left[ D_{\text{KL}}\left(\pi_{\theta_{\text{old}}}(\cdot \mid x, y_{<t}) \;\parallel\; \pi_\theta(\cdot \mid x, y_{<t})\right) \right] \le \delta$$

It looks dense at first glance, so let's break down what every piece does and why it's there:

- **$$\mathbb{E}_{(x, y) \sim \pi_{\theta_{\text{old}}}}[\dots]$$**: The average over prompts $x$ and completions $y$ sampled from the *old* policy. This is why we can reuse a batch of rollouts for multiple gradient steps instead of re-sampling after every single weight update.
- **$$\sum_{t=1}^{\lvert y \rvert}$$**: Sums the objective across every token $t$ in the generated completion of length $$\lvert y \rvert$$.
- **$r_t(\theta) = \frac{\pi_\theta(y_t \mid x, y_{<t})}{\pi_{\theta_{\text{old}}}(y_t \mid x, y_{<t})}$ (Importance Sampling Ratio)**: Compares the probability the *current* model assigns to token $y_t$ against the probability the *old* model assigned when it sampled that token.
- **$\hat{A}_t$ (Estimated Advantage)**: Measures how much better or worse token $y_t$ turned out compared to what was expected at that point in the response.
- **$\text{subject to } D_{\text{KL}}(\dots) \le \delta$ (The Trust Region)**: The **Kullback-Leibler (KL) divergence** measures how far the new token probability distribution $\pi_\theta(\cdot \mid x, y_{<t})$ has shifted from the old one $\pi_{\theta_{\text{old}}}(\cdot \mid x, y_{<t})$ across the vocabulary $K$:

$$D_{\text{KL}}\left(\pi_{\theta_{\text{old}}}(\cdot \mid s) \parallel \pi_\theta(\cdot \mid s)\right) = \sum_{a=1}^K \pi_{\theta_{\text{old}}}(a \mid s) \ln \left( \frac{\pi_{\theta_{\text{old}}}(a \mid s)}{\pi_\theta(a \mid s)} \right)$$

By forcing that average KL distance to stay below a small threshold $\delta$, TRPO guarantees the policy never takes a reckless step off a cliff.

### Why Advantage instead of raw reward?

Suppose a Reward Model scores answers from $0$ to $10$. For the same prompt, a mediocre, rambley answer gets $+6.0$ and a crisp, accurate answer gets $+9.0$. If you train directly on those raw scores, two problems show up:

1. **No directional contrast:** Both $+6.0$ and $+9.0$ are positive, so the optimizer pushes the probabilities of *both* answers up. It still reinforces the mediocre $+6.0$ response, just slightly less than the $+9.0$ one. Subtracting a baseline (the expected average score, say $7.5$) fixes this: $+6.0 - 7.5 = \mathbf{-1.5}$ (pushed down) and $+9.0 - 7.5 = \mathbf{+1.5}$ (pushed up).
2. **High variance across long sequences:** Without a baseline, every single token in a 500-token completion gets pushed up with a huge $+8.0$ weight, including filler words (`"Sure, let me think..."`), typos, or weak intermediate steps. Centering rewards around zero shrinks those noisy swings so the gradient focuses on what actually made a response better or worse than average.

### How Advantage is calculated

At its core, Advantage is just:

$$\hat{A}_t = \text{Actual Quality} - \text{Expected Baseline}$$

There are two common ways to compute that expected baseline in LLMs:

1. **Value Critic (Classic TRPO / PPO):** A separate neural network (the **Critic**, usually the same size as the LLM) predicts $V(s_t)$, the expected total reward from prefix $s_t = (x, y_{<t})$. The advantage is then estimated via **Generalized Advantage Estimation (GAE)** (we'll walk through a 3-token GAE calculation in the PPO section below):

$$\hat{A}_t = \sum_{l=0}^{\infty} (\gamma \lambda)^l \delta_{t+l}^V, \qquad \delta_t^V = R_t + \gamma V(s_{t+1}) - V(s_t)$$

2. **Group Relative Baseline (GRPO):** Instead of training a second LLM-sized Critic, you sample a group of $G$ completions $\{y_1, \dots, y_G\}$ for the same prompt $x$, score each one with $R_i$, and subtract the group mean:

$$\hat{A}_i = \frac{R_i - \text{mean}(\{R_1, \dots, R_G\})}{\text{std}(\{R_1, \dots, R_G\})}$$

That single sequence-level $\hat{A}_i$ is then assigned to every token in completion $y_i$.

### How the ratio and advantage work together

Inside the sum $$\sum_t r_t(\theta) \hat{A}_t$$, the importance ratio $r_t(\theta)$ and the advantage $\hat{A}_t$ work together to tell the optimizer which direction to move $$\pi_\theta(y_t \mid x, y_{<t})$$:

| Ratio $r_t(\theta)$ | Meaning | Effect with Advantage $\hat{A}_t$ |
|---|---|---|
| $r_t(\theta) = 1.0$ | New and old policies assign the exact same probability (true at step 0 of an update). | Baseline state. |
| $r_t(\theta) > 1.0$ | New policy $\pi_\theta$ made token $y_t$ **more likely**. | Good if $\hat{A}_t > 0$ (reward maximized); penalized if $\hat{A}_t < 0$. |
| $r_t(\theta) < 1.0$ | New policy $\pi_\theta$ made token $y_t$ **less likely**. | Good if $\hat{A}_t < 0$; reduces objective if $\hat{A}_t > 0$. |

With concrete numbers:

- **Good token ($\hat{A}_t = +0.5$):** If the update increases the token's probability ($r_t = 1.2$), the product is $1.2 \times (+0.5) = \mathbf{+0.60}$ (higher than the starting $1.0 \times 0.5 = +0.50$). Maximizing the objective rewards the model for making this token more likely.
- **Bad token ($\hat{A}_t = -0.5$):** If the model accidentally makes a bad token more likely ($r_t = 1.2$), the product drops to $1.2 \times (-0.5) = \mathbf{-0.60}$ (worse than $-0.50$). If it makes the bad token *less* likely ($r_t = 0.7$), the product improves to $0.7 \times (-0.5) = \mathbf{-0.35}$, so maximizing the objective pushes $\pi_\theta$ to suppress that token.

### A concrete 2-token example: Collect, Reuse, Refresh

To see why $\pi_{\theta_{\text{old}}}$, the ratio $r_t(\theta)$, and the KL limit $\delta$ work together, imagine a toy LLM whose entire vocabulary has only two tokens: `YES` and `NO`.

- **Prompt $x$:** `"Is 2+2=4?"`
- **Reward rule:** `YES` gets $+1$, `NO` gets $0$. After subtracting the average ($0.5$), `YES` has advantage $\hat{A} = +0.5$ and `NO` has $\hat{A} = -0.5$.
- **Starting policy $\pi_\theta$:** $P(\text{YES}) = 0.6$, $P(\text{NO}) = 0.4$.

Each outer iteration runs in three phases:

#### 1. Collect (once)

Freeze a snapshot $\pi_{\theta_{\text{old}}} = \pi_\theta$ and sample 4 rollouts into a replay buffer:

| Rollout | Output | Saved $\log \pi_{\theta_{\text{old}}}$ | Advantage $\hat{A}$ |
|---|---|---|---|
| 1 | `YES` | $\ln 0.6$ | $+0.5$ |
| 2 | `YES` | $\ln 0.6$ | $+0.5$ |
| 3 | `NO` | $\ln 0.4$ | $-0.5$ |
| 4 | `YES` | $\ln 0.6$ | $+0.5$ |

No more text generation happens during the inner update loop.

#### 2. Reuse ($K = 2$ inner gradient steps)

We reuse those exact 4 saved rows for two gradient steps on $\pi_\theta$:

- **Inner step 1:** Evaluate the current $\pi_\theta$ on the 4 rows. At the start, $\pi_\theta = \pi_{\theta_{\text{old}}}$, so the numerator and denominator are equal ($r_i = 1.0$):

$$\begin{align}
J_{\text{TRPO}}(\theta) &= \frac{1}{N} \sum_{i=1}^{N} \frac{\pi_\theta(y_i \mid x)}{\pi_{\theta_{\text{old}}}(y_i \mid x)}\hat{A}_i \tag{1} \\
&= \frac{1}{4}\left(\frac{\htmlClass{hl-pi-yes}{0.6}}{\htmlClass{hl-old-yes}{0.6}}(\htmlClass{hl-adv-pos}{0.5}) + \frac{\htmlClass{hl-pi-yes}{0.6}}{\htmlClass{hl-old-yes}{0.6}}(\htmlClass{hl-adv-pos}{0.5}) + \frac{\htmlClass{hl-pi-no}{0.4}}{\htmlClass{hl-old-no}{0.4}}(\htmlClass{hl-adv-neg}{-0.5}) + \frac{\htmlClass{hl-pi-yes}{0.6}}{\htmlClass{hl-old-yes}{0.6}}(\htmlClass{hl-adv-pos}{0.5})\right) \tag{2} \\
&= \frac{1}{4}\big(1.0(\htmlClass{hl-adv-pos}{0.5}) + 1.0(\htmlClass{hl-adv-pos}{0.5}) + 1.0(\htmlClass{hl-adv-neg}{-0.5}) + 1.0(\htmlClass{hl-adv-pos}{0.5})\big) = 0.25 \tag{3}
\end{align}$$

  In this formula, the denominators ($\htmlClass{hl-old-yes}{0.6}$, $\htmlClass{hl-old-no}{0.4}$) and advantages ($\htmlClass{hl-adv-pos}{+0.5}$, $\htmlClass{hl-adv-neg}{-0.5}$) are frozen constants, so taking the gradient with respect to $\theta$ only differentiates the numerators $\htmlClass{hl-pi-yes}{\pi_\theta(\text{YES})}$ and $\htmlClass{hl-pi-no}{\pi_\theta(\text{NO})}$:

$$\begin{align}
\nabla_\theta J_{\text{TRPO}}(\theta) &= \frac{1}{N} \sum_{i=1}^{N} \frac{\hat{A}_i}{\pi_{\theta_{\text{old}}}(y_i \mid x)} \nabla_\theta \pi_\theta(y_i \mid x) \tag{1} \\
&= \frac{1}{4}\left( \frac{\htmlClass{hl-adv-pos}{+0.5}}{\htmlClass{hl-old-yes}{0.6}}\,\nabla_\theta \htmlClass{hl-pi-yes}{\pi_\theta(\text{YES})} + \frac{\htmlClass{hl-adv-pos}{+0.5}}{\htmlClass{hl-old-yes}{0.6}}\,\nabla_\theta \htmlClass{hl-pi-yes}{\pi_\theta(\text{YES})} + \frac{\htmlClass{hl-adv-neg}{-0.5}}{\htmlClass{hl-old-no}{0.4}}\,\nabla_\theta \htmlClass{hl-pi-no}{\pi_\theta(\text{NO})} + \frac{\htmlClass{hl-adv-pos}{+0.5}}{\htmlClass{hl-old-yes}{0.6}}\,\nabla_\theta \htmlClass{hl-pi-yes}{\pi_\theta(\text{YES})} \right) \tag{2} \\
&= +0.625\,\nabla_\theta \htmlClass{hl-pi-yes}{\pi_\theta(\text{YES})} - 0.3125\,\nabla_\theta \htmlClass{hl-pi-no}{\pi_\theta(\text{NO})} \tag{3}
\end{align}$$

  Notice that the scalar $0.25$ itself is never used to update weights; it is just a number you log (like training loss) to verify the objective is climbing. What actually updates the weights is the gradient $\nabla_\theta J_{\text{TRPO}}(\theta)$ in $\theta_{\text{new}} = \theta_{\text{old}} + \alpha \nabla_\theta J_{\text{TRPO}}(\theta)$:

  - **$\nabla_\theta \htmlClass{hl-pi-yes}{\pi_\theta(\text{YES})}$** is the direction in weight space that raises the `YES` logit fastest. Multiplying by **$+0.625$** moves the weights *with* that direction, increasing $P(\text{YES})$.
  - **$\nabla_\theta \htmlClass{hl-pi-no}{\pi_\theta(\text{NO})}$** is the direction that raises the `NO` logit fastest. Multiplying by **$-0.3125$** moves the weights *against* that direction, decreasing $P(\text{NO})$.

  Together they shift $P(\text{YES})$ up (say to $0.72$) and $P(\text{NO})$ down (to $0.28$). We check $D_{\text{KL}}(\pi_{\theta_{\text{old}}} \parallel \pi_\theta)$ and see it is still safely under $\delta$.

- **Inner step 2:** Do not resample. Re-evaluate $\pi_\theta$ on the *same* 4 rows. Now `YES` rows have ratio $r = 0.72 / 0.6 = 1.2$ (positive advantage, so still pulled up) and the `NO` row has $r = 0.28 / 0.4 = 0.7$ (negative advantage, so pushed further down):

$$\begin{align}
J_{\text{TRPO}}(\theta) &= \frac{1}{N} \sum_{i=1}^{N} \frac{\pi_\theta(y_i \mid x)}{\pi_{\theta_{\text{old}}}(y_i \mid x)}\hat{A}_i \tag{1} \\
&= \frac{1}{4}\left(\frac{\htmlClass{hl-pi-yes}{0.72}}{\htmlClass{hl-old-yes}{0.6}}(\htmlClass{hl-adv-pos}{0.5}) + \frac{\htmlClass{hl-pi-yes}{0.72}}{\htmlClass{hl-old-yes}{0.6}}(\htmlClass{hl-adv-pos}{0.5}) + \frac{\htmlClass{hl-pi-no}{0.28}}{\htmlClass{hl-old-no}{0.4}}(\htmlClass{hl-adv-neg}{-0.5}) + \frac{\htmlClass{hl-pi-yes}{0.72}}{\htmlClass{hl-old-yes}{0.6}}(\htmlClass{hl-adv-pos}{0.5})\right) \tag{2} \\
&= \frac{1}{4}\big(1.2(\htmlClass{hl-adv-pos}{0.5}) + 1.2(\htmlClass{hl-adv-pos}{0.5}) + 0.7(\htmlClass{hl-adv-neg}{-0.5}) + 1.2(\htmlClass{hl-adv-pos}{0.5})\big) = 0.3625 \tag{3}
\end{align}$$

  Another update pushes $P(\text{YES})$ to $0.80$ (and $P(\text{NO})$ to $0.20$). Now $D_{\text{KL}}$ is getting close to $\delta$.

#### 3. Refresh

Once $K = 2$ steps finish (or KL hits $\delta$), we stop. The saved $\log \pi_{\theta_{\text{old}}}$ values (from $0.6 / 0.4$) are now stale, so we throw away the 4-row buffer, set $\pi_{\theta_{\text{old}}} \leftarrow \pi_\theta$ (now $0.80 / 0.20$), and go back to Step 1 to sample fresh rollouts.

### Why TRPO didn't scale to 7B+ LLMs

In normal LLM training, you run one backward pass and each weight gets a simple signal (gradient): go a bit up or a bit down. That's relatively cheap.

TRPO's hard KL limit ($D_{\text{KL}} \le \delta$) is not as simple. Changing one weight by `0.001` might barely move the output probabilities, while changing another weight by `0.001` might spike the KL divergence past $\delta$. We need to know how big a step is safe without breaking the threshold. In other words, TRPO has to estimate how sensitive the output distribution is to pairs of weights interacting (via a matrix called the **Fisher Information Matrix** $F$).

For a 7B-parameter LLM, that matrix would be $7\text{B} \times 7\text{B}$, which is infeasible to store in GPU memory. TRPO gets around storing it by running an iterative solver (`Conjugate Gradient`), which means doing **many extra backward-style passes** on every single training step just to compute one safe update. Even on a ~7B model that already pushes VRAM to the limit. For larger models it just does not scale.

## PPO: keeping TRPO's intuition without the Hessian

**Proximal Policy Optimization (PPO)** keeps TRPO's core idea, don't let updates move too far, but removes the expensive part, second-order constraint. Instead, it uses two lightweight mechanisms: **ratio clipping** and a **KL penalty**.

![The Four Models in Standard RLHF (PPO)](images/02-ppo-4-models.png)

In standard RLHF, PPO juggles four LLM-sized models in memory:

- **Policy Model (Actor) $\pi_\theta$:** The LLM being fine-tuned (trainable).
- **Reference Model $\pi_{\text{ref}}$:** A frozen copy of the initial SFT checkpoint, used to anchor the policy (keeps new weights relatively close to the original ones).
- **Reward Model $r_\phi$:** A frozen classifier trained on human preferences that scores a full `(prompt, completion)` pair.
- **Value Model (Critic) $V_\phi$:** A trainable network (usually the same size as the Policy) that predicts the expected future reward $V_\phi(s_t)$ at each token step.

### 1. The clipped surrogate objective

Instead of constraining KL with a Hessian, PPO simply clips the probability ratio $r_t(\theta)$ so it can't move outside $[1 - \epsilon, 1 + \epsilon]$ range (typically $\epsilon = 0.1$ or $0.2$):

$$L_{\text{actor}}(\theta) = -\hat{\mathbb{E}}_t \left[ \min\left( r_t(\theta)\hat{A}_t, \, \text{clip}(r_t(\theta), 1-\epsilon, 1+\epsilon)\hat{A}_t \right) \right]$$

- Sign of **$\hat{A}_t$** tells the optimizer whether to push token $y_t$'s probability up or down, and its magnitude scales how strongly.
- **$\min(\dots)$ + $\text{clip}(r_t(\theta), 1-\epsilon, 1+\epsilon)$** creates a **one-sided cap** on how much gain you can claim in one batch. For a good token ($\hat{A}_t > 0$), it flattens to zero gradient once $r_t > 1 + \epsilon$, but keeps the full gradient if $r_t < 1 - \epsilon$ (so it can still pull a good token back up). For a bad token ($\hat{A}_t < 0$), it flattens once $r_t < 1 - \epsilon$, but keeps the full gradient if $r_t > 1 + \epsilon$ (so it can still push a bad token back down).
- **The leading minus sign** is needed since optimizers minimize loss, so negating the expected reward turns maximization into minimization.

To see why that one-sided cap matters, we can take a look at 3 examples. Let's assume $\epsilon = 0.2$ (band $[0.8, 1.2]$) and our earlier `YES`/`NO` example:

#### A. Scenario one: good token

We have a "good token" ($\hat{A}_t = +0.5$). Suppose $P(\text{YES})$ climbs from $0.60$ to $0.78$, giving $r_t = 0.78 / 0.60 = 1.3$. Unclipped is $1.3(0.5) = +0.65$; clipped is $1.2(0.5) = +0.60$. Taking $\min(+0.65, +0.60)$ picks **$+0.60$**, a constant with zero gradient (because inside $\min$ we take $(1 + \epsilon)\hat{A}_t \rightarrow$ no $\theta$ $\rightarrow$ no gradient with respect to $\theta$ $\rightarrow\$ no weight updates), stopping $P(\text{YES})$ from overshooting higher on this batch.

#### B. Scenario two: bad token

We have a "bad token" ($\hat{A}_t = -0.5$). Suppose $P(\text{NO})$ drops from $0.40$ to $0.28$, giving $r_t = 0.28 / 0.40 = 0.7$. Unclipped is $0.7(-0.5) = -0.35$; clipped is $0.8(-0.5) = -0.40$. Taking $\min(-0.35, -0.40)$ picks **$-0.40$**, again a constant with zero gradient, stopping $P(\text{NO})$ from being crushed further.

#### Why min instead of just plain clip

Plain `clip(...)` alone would flatline at *both* ends, so if a bad token ($\hat{A}_t = -0.5$) drifted up to $r_t = 1.3$, you'd get zero gradient to un-learn it. With $\min(-0.65, -0.60) = -0.65$, PPO picks the **unclipped** branch and keeps the full gradient to push that bad token back down. `min(...)` caps speculative gains past the trust region while still letting the optimizer undo bad drift.

#### Why does clipping kill the gradient?

- **Inside the range (e.g., $r_t = 1.1$):** The objective uses $$r_t(\theta)\hat{A}_t = \frac{\pi_\theta(\text{YES})}{0.6}(0.5)$$. If nudging $\theta$ raises $P(\text{YES})$ from $0.66$ to $0.67$, $r_t$ rises from $1.10$ to $1.117$, and the objective rises from $0.550$ to $0.558$. Because the output moved, the slope is non-zero, so backpropagation updates $\theta$.
- **Past the cap (e.g., $r_t = 1.3$):** The `min` picks the clipped branch $1.2(0.5) = 0.60$. If nudging $\theta$ raises $P(\text{YES})$ from $0.78$ to $0.79$, $r_t$ goes from $1.30$ to $1.317$, but `clip(1.317, 0.8, 1.2)` is *still* $1.2$, so the objective stays stuck at $0.60$. Because the output didn't change at all ($\frac{d}{d\theta}[0.60] = 0$), the gradient is **zero** and the weights stop moving for that token.

### 2. The KL penalty against reward hacking

Reward Models are good but not perfect proxies of factual rewards. LLMs are known for notorious reward hacking. Left unchecked, an LLM will find quirks in $r_\phi$ (e.g. repeating flattering phrases or weird formatting), that score high despite being low quality. PPO prevents this by subtracting a KL penalty from the reward at every step:

$$R(x, y) = r_\phi(x, y) - \beta D_{\text{KL}}\left(\pi_\theta(y \mid x) \parallel \pi_{\text{ref}}(y \mid x)\right)$$

Here $\beta$ controls how strongly $\pi_\theta$ is regularized toward the frozen SFT model $\pi_{\text{ref}}$. If the policy diverges too far from natural language and begins reward hacking, the KL penalty reduces the total reward.

In practice, using Kullback-Leibler divergence works great because it measures **how surprised the original SFT model would be by the new RL model's answer**. It does this by comparing the log-probabilities of each token in a sampled response under both models. As a concrete example, assume $y$ is a sampled response:

$$D_{\text{KL}}\left(\pi_\theta(y \mid x) \parallel \pi_{\text{ref}}(y \mid x)\right) \approx \sum_{t=1}^{|y|} \ln \frac{\pi_\theta(y_t \mid x, y_{<t})}{\pi_{\text{ref}}(y_t \mid x, y_{<t})}$$

- in case of a normal answer ($\pi_\theta \approx \pi_{\text{ref}}$) the ratio is around $1.0$, and $\ln(1.0) = 0$, so the KL penalty is almost zero.
- when a reward-hacking answer occurs (e.g., the RL model starts repeating a weird phrase it now gives $P_\theta = 0.80$ to), the frozen SFT model only gave that phrase $P_{\text{ref}} = 0.01$. That token alone adds $\ln(0.80 / 0.01) \approx +4.38$ to the KL term, subtracting $\beta \cdot 4.38$ from the reward and pulling the model back toward natural text.

### 3. The Critic and Generalized Advantage Estimation (GAE)

In PPO, the **Critic** $V_\phi(s_t)$ is a second neural network (with its own weights $\phi$ and a scalar head on top) that supplies that **Expected Baseline**: it predicts the expected final reward from any partial prefix $s_t = (x, y_{<t})$. After seeing `"The"`, it might predict $V_\phi(s_1) = 0.2$; after `"The sky"`, it might raise its prediction to $V_\phi(s_2) = 0.5$.

When I first read about PPO, I had a hard time understanding why we need a whole second model, but the reasons are actually fairly straightforward:

1. **You only sample one answer per prompt:** Easy prompts naturally score higher than hard prompts. Since standard PPO typically samples just **one** completion per prompt (unlike GRPO, which samples a group and averages them), it needs the Critic to guess what an average answer to *that* prompt would score.
2. **Token-by-token credit assignment:** The Reward Model only gives **one** score at the very last token of a 500-token response. Because the Critic estimates $V_\phi(s_t)$ at *every* token along the way, PPO can spot which specific tokens raised or lowered the expected quality instead of treating all 500 tokens identically (the following example should make it clear).

#### How the Critic learns

Once a rollout finishes and we observe the real rewards, we train the Critic to make better baseline predictions using Mean Squared Error (MSE):

$$L_{\text{critic}}(\phi) = \hat{\mathbb{E}}_t \left[ \left( V_\phi(s_t) - V_t^{\text{target}} \right)^2 \right]$$

- **$V_\phi(s_t)$** is the Critic's *predicted* baseline at token $t$.
- **$V_t^{\text{target}}$** is the *actual observed return* from token $t$ onward.

In the simplest setup, $V_t^{\text{target}}$ would just be the raw sum of future rewards ($G_t = r_t + \gamma r_{t+1} + \dots$). In practice, PPO computes $$V_t^{\text{target}} = \hat{A}_t + V_{\phi_{\text{old}}}(s_t)$$ for two simple reasons:

1. **Less noise, same target as the Actor:** Because Advantage is $$\hat{A}_t = \text{Return} - V_{\phi_{\text{old}}}(s_t)$$, adding $V_{\phi_{\text{old}}}(s_t)$ back simply recovers the Return that GAE just computed for the Actor. Instead of using the raw, noisy sum of rewards across a 500-token sequence, both the Actor and the Critic agree on the same GAE-smoothed return.
2. **Frozen target ($V_{\phi_{\text{old}}}$):** Just like $\pi_{\theta_{\text{old}}}$, $V_{\phi_{\text{old}}}(s_t)$ is saved once during rollout collection. Using that frozen snapshot keeps $V_t^{\text{target}}$ fixed across the inner update steps so the Critic isn't chasing a moving target while $\phi$ updates.

Minimizing $(V_\phi(s_t) - V_t^{\text{target}})^2$ pushes the Critic's baseline predictions closer to reality over training.

#### The 1-step Temporal Difference (TD) error ($\delta_t$)

To figure out whether a single token $y_t$ helped or hurt, PPO plugs those Critic predictions straight back into $\text{Actual Quality} - \text{Expected Baseline}$ one token at a time:

$$\delta_t = \underbrace{r_t + \gamma V_\phi(s_{t+1})}_{\text{Actual Quality (1 step later)}} - \underbrace{V_\phi(s_t)}_{\text{Expected Baseline}}$$

- **$V_\phi(s_t)$**: What the Critic expected *before* generating token $y_t$.
- **$r_t + \gamma V_\phi(s_{t+1})$**: The reality one step later, consisting of the immediate step reward $r_t$ plus the Critic's *updated* expectation $V_\phi(s_{t+1})$ after seeing token $y_t$. The discount factor $\gamma \in [0, 1]$ weights future rewards (usually $\gamma = 1.0$ for LLMs since completions have finite length).

The difference $\delta_t$ is often called the **"surprise"** at token $t$. Here, "surprise" does not mean weird or random; it means **the outcome just got better (or worse) than the Critic expected**. Think of it like a live score predictor: before the model picked `" sky"`, the Critic looked at `"The"` and predicted `0.5`. Right after `" sky"` was generated, the Critic looked at `"The sky"` and raised its prediction to `0.8`. That $+0.3$ jump means picking `" sky"` put the answer in a better position than an average token would have, so we want to increase `" sky"`'s probability. If a bad token made the prediction drop from `0.5` to `0.1`, $\delta_t$ would be negative ($-0.4$), pushing its probability down.

At first glance, the step reward $r_t$ looks strange in LLMs because only the very last token $T$ gets the Reward Model score $R_{\text{RM}}$, while every earlier token ($t < T$) only gets a negative KL penalty:

$$r_t = \begin{cases} -\beta \cdot D_{\text{KL}}\left(\pi_\theta(a_t \mid s_t) \,\Vert\, \pi_{\text{ref}}(a_t \mid s_t)\right) & \text{if } t < T \\ R_{\text{RM}}(s, a) - \beta \cdot D_{\text{KL}}\left(\pi_\theta(a_T \mid s_T) \,\Vert\, \pi_{\text{ref}}(a_T \mid s_T)\right) & \text{if } t = T \end{cases}$$

At first glance this does not make much sense. Why do we need to split it this way, and how does $D_{\text{KL}}$ connect to the Critic's value $V_\phi(s_t)$? This is a crucial part of PPO and although it might be hard (at least it was for me initially :)), it is important to grasp this concept.

It was helpful for me to think of the total score we want to maximize as **revenue minus a per-token tax**:

$$\text{Total Net Score} = \underbrace{R_{\text{RM}}(s, a)}_{\text{final revenue}} - \underbrace{\beta \sum_{t=1}^{T} D_{\text{KL}}(\pi_\theta(a_t \mid s_t) \parallel \pi_{\text{ref}}(a_t \mid s_t))}_{\text{drift tax paid on each token}}$$

1. **Why $V_\phi(s_t)$ includes $D_{\text{KL}}$:** $D_{\text{KL}}$ here compares the current policy $\pi_\theta$ against the **frozen SFT model $\pi_{\text{ref}}$** (not $\pi_{\theta_{\text{old}}}$). Because PPO's goal is to maximize $R_{\text{RM}}$ *minus* that drift tax, the Critic $V_\phi(s_t)$ is trained to predict the **net remaining return** from state $s_t$: expected final $R_{\text{RM}}$ minus the expected future KL tax for the rest of the answer.
2. **Why $R_{\text{RM}}$ only appears at $t = T$:** A Reward Model can only score a finished `(prompt, full_answer)` pair, so the "revenue" arrives at the final token $T$, while each intermediate token pays its own small KL tax $r_t = -\beta D_{\text{KL}}$.
3. **Why early tokens aren't punished unfairly:** If the Critic expects a normal token to cost `-0.02` in KL tax, then after generating that token, `0.02` less tax remains ahead, so $V_\phi(s_{t+1})$ is `+0.02` higher and cancels out $r_t = -0.02$ in $\delta_t = r_t + \gamma V_\phi(s_{t+1}) - V_\phi(s_t)$. Early tokens only get penalized if they drift *more* than expected (e.g., `-0.50` on a weird reward-hacking word) or hurt the final $R_{\text{RM}}$; otherwise, GAE passes the final $+R_{\text{RM}}$ backward so good early tokens still get a positive Advantage $\hat{A}_t$.

#### What is GAE and how does it work?

**Generalized Advantage Estimation (GAE)** is the algorithm PPO uses to turn those per-token TD errors ($\delta_t$) into a final Advantage score ($\hat{A}_t$) for every token.

To understand why we need it, look at the two extremes of how far ahead you can look when scoring token $t$:

- **1-step lookahead ($\lambda = 0$):** Only uses $\delta_t = r_t + \gamma V_\phi(s_{t+1}) - V_\phi(s_t)$. It trusts the Critic's guess $V_\phi(s_{t+1})$ for the rest of the sequence, which gives **low variance**, but adds **Critic bias** if the Critic's predictions aren't accurate yet.
- **Full-sequence return ($\lambda = 1$):** Waits all the way to the actual final score $R_{\text{RM}}$ instead of trusting $V_\phi(s_{t+1})$, so there is **no Critic bias**. However, in a 500-token answer, one starting token can lead to thousands of random downstream continuations (`+1` to `+9`), so a single rollout's final score swings wildly (**high variance**).

GAE sits in the middle using a decay knob $\lambda \in [0, 1]$ (typically $\lambda = 0.95$). Instead of picking just 1 step or all $T$ steps, it takes a **decaying sum of every future surprise** from token $t$ to the end of the completion:

$$\hat{A}_t^{\text{GAE}} = \delta_t + (\gamma\lambda)\delta_{t+1} + (\gamma\lambda)^2\delta_{t+2} + \dots = \sum_{l=0}^{T-t} (\gamma \lambda)^l \delta_{t+l}$$

Each step further into the future gets multiplied by another factor of $\gamma\lambda$, so nearby surprises count the most while distant, noisier surprises fade out.

In code, we don't recompute that sum from scratch for every token. Because each term is just $\delta_t$ plus $\gamma\lambda$ times the next token's sum, GAE computes the exact same result in one fast pass **backwards** from the last token $T$ to token $1$ (starting with $\hat{A}_{T+1}^{\text{GAE}} = 0$):

$$\hat{A}_t^{\text{GAE}} = \delta_t + (\gamma \lambda) \hat{A}_{t+1}^{\text{GAE}}$$

#### A 3-token intuition check

Suppose the model generates `["The", " sky", " blue."]` with $\gamma = 1.0$, $\lambda = 0.5$ ($\gamma\lambda = 0.5$), no intermediate KL rewards ($r_1 = r_2 = 0$), and a final Reward Model score of $r_3 = 1.0$. Before each step, the Critic predicts the expected final score:

- $V(s_1) = 0.2$ (before `"The"`)
- $V(s_2) = 0.5$ (after `"The"`)
- $V(s_3) = 0.8$ (after `"The sky"`)
- $V(s_4) = 0.0$ (terminal state after the sequence ends, so no future reward remains)

**Step 1: Compute each token's 1-step surprise (TD error)**

Using $\delta_t = r_t + \gamma V(s_{t+1}) - V(s_t)$, we measure how much better than expected each token turned out right after it was generated:

- **Token 3 (`" blue."`):** $\delta_3 = 1.0 + 1.0(0.0) - 0.8 = \mathbf{0.2}$ (Critic expected $0.8$, actual final score was $1.0$, so $+0.2$ better than expected)
- **Token 2 (`" sky"`):** $\delta_2 = 0.0 + 1.0(0.8) - 0.5 = \mathbf{0.3}$ (Critic's outlook jumped from $0.5$ to $0.8$)
- **Token 1 (`"The"`):** $\delta_1 = 0.0 + 1.0(0.5) - 0.2 = \mathbf{0.3}$ (Critic's outlook jumped from $0.2$ to $0.5$)

**Step 2: Accumulate Advantage backwards with GAE**

Using $$\hat{A}_t = \delta_t + (\gamma\lambda)\hat{A}_{t+1} = \delta_t + 0.5\,\hat{A}_{t+1}$$, each token's Advantage is **its own 1-step surprise $\delta_t$ plus half ($\gamma\lambda = 0.5$) of the future surprises it helped unlock**:

- **Token 3:** $\hat{A}_3 = \delta_3 = \mathbf{0.2}$ (nothing comes after token 3)
- **Token 2:** $\hat{A}_2 = 0.3 + 0.5(0.2) = \mathbf{0.4}$ (its own $+0.3$ surprise, plus $0.5 \times 0.2$ from token 3)
- **Token 1:** $\hat{A}_1 = 0.3 + 0.5(0.4) = \mathbf{0.5}$ (its own $+0.3$ surprise, plus $0.5 \times 0.4$ from tokens 2 and 3)

| Token ($t$) | Text | Reward ($r_t$) | Critic ($V$) | TD Error ($\delta_t$) | Advantage ($\hat{A}_t$) |
|---|---|---|---|---|---|
| **1** | `"The"` | $0.0$ | $0.2$ | $0.3$ | **$+0.5$** |
| **2** | `" sky"` | $0.0$ | $0.5$ | $0.3$ | **$+0.4$** |
| **3** | `" blue."` | $1.0$ | $0.8$ | $0.2$ | **$+0.2$** |

Every token gets a positive advantage, and Token 1 gets the largest boost ($+0.5$) because starting the response well set up the $+1.0$ outcome.

## DPO: skipping the Reward Model and RL loop

In theory PPO works great, but running four LLM-sized models in VRAM and sampling new rollouts at every training step is extremely slow and inefficient. **Direct Preference Optimization (DPO)** skips the Reward Model, the Critic, and the online RL loop altogether. Instead, it uses an algebraic trick to turn the exact same KL-constrained RLHF objective into a simple classification loss over static preference pairs `(prompt, winning_answer, losing_answer)`.

### 1. Start from the RLHF objective

We begin with the exact same goal PPO optimizes: maximize the expected reward $r(x, y)$ while keeping $\pi_\theta$ close to the frozen SFT reference $\pi_{\text{ref}}$:

$$\max_{\pi_\theta} \mathbb{E}_{x \sim \mathcal{D},\, y \sim \pi_\theta(y \mid x)} \left[ r(x, y) \right] - \beta \, D_{\text{KL}}\left( \pi_\theta(y \mid x) \parallel \pi_{\text{ref}}(y \mid x) \right)$$

### 2. Write down what the optimal policy looks like

If you solve that maximization problem on paper (without restricting $\pi_\theta$ to neural network weights yet), the mathematically optimal policy $\pi^*$ has a clean closed form:

$$\pi^*(y \mid x) = \frac{1}{Z(x)} \, \pi_{\text{ref}}(y \mid x) \exp\left( \frac{1}{\beta} r(x, y) \right)$$

Intuitively, this says the best policy simply starts from the SFT probabilities $\pi_{\text{ref}}(y \mid x)$ and scales each answer up or down by $\exp(r(x, y) / \beta)$. The term $Z(x) = \sum_y \pi_{\text{ref}}(y \mid x) \exp\left(\frac{1}{\beta} r(x, y)\right)$ is just a normalizing constant so all probabilities sum to $1$. The catch is that $Z(x)$ sums over *every possible completion $y$*, which is impossible to compute for an LLM.

### 3. Flip the equation to isolate the reward $r(x, y)$

Instead of solving for $$\pi^*$$, rearrange the equation to express $r(x, y)$ in terms of $$\pi^*$$ and $\pi_{\text{ref}}$:

$$\begin{align}
\frac{\pi^*(y \mid x)}{\pi_{\text{ref}}(y \mid x)} \, Z(x) &= \exp\left( \frac{1}{\beta} r(x, y) \right) \tag{1} \\
\log \frac{\pi^*(y \mid x)}{\pi_{\text{ref}}(y \mid x)} + \log Z(x) &= \frac{1}{\beta} r(x, y) \tag{2} \\
r(x, y) &= \beta \log \frac{\pi^*(y \mid x)}{\pi_{\text{ref}}(y \mid x)} + \beta \log Z(x) \tag{3}
\end{align}$$

This is the key insight: **any reward function can be rewritten purely in terms of the policy probabilities**, plus some $\beta \log Z(x)$ constant.

### 4. Plug into Bradley-Terry so $Z(x)$ cancels out

In preference datasets, we have pairs $(y_w, y_l)$ where a human (or AI judge) preferred the winning answer $y_w$ over the losing answer $y_l$. The **Bradley-Terry** model turns the reward gap between two answers into a probability that $y_w$ beats $y_l$:

$$p(y_w \succ y_l \mid x) = \sigma\big( r(x, y_w) - r(x, y_l) \big)$$

where $\sigma(z) = \frac{1}{1 + e^{-z}}$ is the sigmoid function, mapping any gap from $(-\infty, +\infty)$ into a probability in $(0, 1)$.

Now substitute our Step 3 formula for $r(x, y_w)$ and $r(x, y_l)$ into $r(x, y_w) - r(x, y_l)$:

$$\begin{align}
r(x, y_w) - r(x, y_l) &= \left(\beta \log \frac{\pi^*(y_w \mid x)}{\pi_{\text{ref}}(y_w \mid x)} + \beta \log Z(x)\right) - \left(\beta \log \frac{\pi^*(y_l \mid x)}{\pi_{\text{ref}}(y_l \mid x)} + \beta \log Z(x)\right) \tag{1} \\
&= \beta \log \frac{\pi^*(y_w \mid x)}{\pi_{\text{ref}}(y_w \mid x)} - \beta \log \frac{\pi^*(y_l \mid x)}{\pi_{\text{ref}}(y_l \mid x)} \tag{2}
\end{align}$$

Because both $y_w$ and $y_l$ share the same prompt $x$, they have the exact same $\beta \log Z(x)$ term, so we can cancel out $Z(x)$.

### 5. The DPO loss function

In our preference dataset $\mathcal{D} = \{(x, y_w, y_l)\}$, we already know the ground truth since a human (or judge) chose $y_w$ over $y_l$, so the true probability that $y_w$ beats $y_l$ is **$1.0$. Now, we want our model's predicted probability $p_\theta(y_w \succ y_l \mid x)$ to match that truth and get as close to $1$ as possible.

We have to turn that general idea into a loss function an optimizer can minimize. In DPO, they did it by using **negative log-likelihood** in two steps:

1. $\log(p_\theta)$ moves in the same direction as $p_\theta$, reaching $0$ when $p_\theta = 1$ and dropping toward $-\infty$ when $p_\theta \to 0$. Additionaly using $\log$ is a standard trick to turn products across samples into sums, which keeps gradients clean (no exploding/vanishing gradients).
2. Standard optimizers minimize loss rather than maximize scores. So by flipping the sign to $-\log(p_\theta)$ means a near-perfect prediction ($p_\theta \approx 1$) gives a loss near **$0$**, while a wrong prediction ($p_\theta \to 0$) gives a huge positive loss.

By combining these steps we get the final `DPO` loss, which is a standard binary cross-entropy:

$$\mathcal{L}_{\text{DPO}}(\theta; \pi_{\text{ref}}) = -\mathbb{E}_{(x, y_w, y_l) \sim \mathcal{D}} \left[ \log \sigma \left( \beta \log \frac{\pi_\theta(y_w \mid x)}{\pi_{\text{ref}}(y_w \mid x)} - \beta \log \frac{\pi_\theta(y_l \mid x)}{\pi_{\text{ref}}(y_l \mid x)} \right) \right]$$

### 6. How the gradient updates the weights

It is not mandatory, but I always liked to track how to derive the gradient from the loss function to get a better understanding of the full update rule. Substituting $$u_\theta = \hat{r}_\theta(x, y_w) - \hat{r}_\theta(x, y_l)$$, the loss for a single pair is $-\log \sigma(u_\theta)$. We can differentiate it in four steps:

1. **Chain rule on $\log \sigma(u_\theta)$:** The derivative of $\log f(x)$ is $\frac{f'(x)}{f(x)}$, and the sigmoid derivative is $\sigma'(u) = \sigma(u)\big(1 - \sigma(u)\big)$:
   $$\begin{align}\nabla_\theta \big[-\log \sigma(u_\theta)\big] &= -\frac{\sigma'(u_\theta)}{\sigma(u_\theta)} \, \nabla_\theta u_\theta \tag{1} \\ &= -\frac{\sigma(u_\theta)\big(1 - \sigma(u_\theta)\big)}{\sigma(u_\theta)} \, \nabla_\theta u_\theta \tag{2} \\ &= -\big(1 - \sigma(u_\theta)\big) \, \nabla_\theta u_\theta \tag{3}\end{align}$$
2. **Flip the sigmoid:** Using the identity $1 - \sigma(u) = \sigma(-u)$ (since $$-u_\theta = \hat{r}_\theta(x, y_l) - \hat{r}_\theta(x, y_w)$$):
   $$1 - \sigma(u_\theta) = \sigma(-u_\theta) = \sigma\big(\hat{r}_\theta(x, y_l) - \hat{r}_\theta(x, y_w)\big)$$
3. **Differentiate $u_\theta$:** Expand the log-ratios inside $u_\theta$:
   $$u_\theta = \beta \big(\log \pi_\theta(y_w \mid x) - \log \pi_{\text{ref}}(y_w \mid x)\big) - \beta \big(\log \pi_\theta(y_l \mid x) - \log \pi_{\text{ref}}(y_l \mid x)\big)$$
   Because $\pi_{\text{ref}}$ is frozen (does not depend on $\theta$), $\nabla_\theta \log \pi_{\text{ref}}(\dots) = 0$ and both reference terms drop out:
   $$\nabla_\theta u_\theta = \beta \left( \nabla_\theta \log \pi_\theta(y_w \mid x) - \nabla_\theta \log \pi_\theta(y_l \mid x) \right)$$
4. **Combine them** and take the expectation over the dataset $\mathcal{D}$:
   $$\nabla_\theta \mathcal{L}_{\text{DPO}}(\theta) = -\beta \, \mathbb{E}_{(x, y_w, y_l) \sim \mathcal{D}} \left[ \underbrace{\sigma\left(\hat{r}_\theta(x, y_l) - \hat{r}_\theta(x, y_w)\right)}_{\text{Weight factor } \hat{w}} \left( \nabla_\theta \log \pi_\theta(y_w \mid x) - \nabla_\theta \log \pi_\theta(y_l \mid x) \right) \right]$$

To see why this pushes $y_w$ up and $y_l$ down, we need to plug $$\nabla_\theta \mathcal{L}_{\text{DPO}}$$ into a gradient descent step $$\theta_{\text{new}} = \theta_{\text{old}} - \alpha \nabla_\theta \mathcal{L}_{\text{DPO}}(\theta)$$. The minus sign from gradient descent and the $-\beta$ in front of the gradient cancel out:

$$\theta_{\text{new}} = \theta_{\text{old}} + \alpha \beta \, \mathbb{E} \left[ \hat{w} \left( \underbrace{+\nabla_\theta \log \pi_\theta(y_w \mid x)}_{\text{moves WITH } y_w \text{ (up)}} \; \underbrace{- \; \nabla_\theta \log \pi_\theta(y_l \mid x)}_{\text{moves AGAINST } y_l \text{ (down)}} \right) \right]$$

Each piece has a clear role:

- gradient descent adds $\nabla_\theta \log \pi_\theta(y_w \mid x)$ (increasing the winning response's log-probability) and subtracts $\nabla_\theta \log \pi_\theta(y_l \mid x)$ (decreasing the losing response's log-probability).
- $$\hat{w} = \sigma\left(\hat{r}_\theta(x, y_l) - \hat{r}_\theta(x, y_w)\right)$$ scales the update by how wrong the model currently is. If the model already prefers $y_w$ over $y_l$ by e.g. $+5$, then $\hat{w} = \sigma(-5) \approx 0.007$ and the model barely updates. If it wrongly prefers $y_l$ over $y_w$ by $+5$, then $\hat{w} = \sigma(+5) \approx 0.993$ and the gradient hits at full strength.

| Property | Standard RLHF (PPO) | Direct Preference Optimization (DPO) |
|---|---|---|
| **Active Models in VRAM** | 4 (Policy, Reference, Reward, Value) | 2 (Policy, Reference) |
| **Reward Model Required** | Yes (Trained separately) | No (Implicit in the policy) |
| **Online Generation** | Required every step | None (Offline static pairs) |
| **Complexity & Stability** | High (clipping, GAE, value fitting) | Low (binary cross-entropy loss) |
| **On-Policy Exploration** | Yes (learns from its own fresh mistakes) | No (limited to static dataset pairs) |
| **Main Advantage** | Explores new solutions, works with live verifiers/RMs, higher ceiling on reasoning | ~50% less VRAM, much faster, simple & stable to train |

**DPO** wins on simplicity, speed, and memory when you already have clean preference pairs `(winner, loser)`. **PPO** wins when you need the model to actively explore new solutions on-policy and learn from its own mistakes, which is why online RL still dominates math, coding, and agentic reasoning.

## GRPO: online RL without the Critic

As I mentioned in the table above DPO is great for offline preference pairs, but for many complex tasks like math and code generation we want the model to be able to **explore** reasoning paths online and get verified by unit tests. That's why you still want online RL rather than static pairs. The biggest problem in PPO is the **Critic** model, which eats around half the VRAM.

**Group Relative Policy Optimization (GRPO)** eliminates the Critic entirely. Instead of training a second neural network to predict the baseline $V(s_t)$, GRPO estimates the baseline empirically by sampling a **group** of $G$ completions $\{o_1, o_2, \dots, o_G\}$ for the same prompt $q$:

![Group Relative Policy Optimization (GRPO)](images/03-grpo-group-sampling.png)

1. **Group Sampling:** Sample $G$ outputs $\{o_1, o_2, \dots, o_G\}$ from $\pi_{\theta_{\text{old}}}(\cdot \mid q)$.
2. **Reward Scoring:** Score each output $o_i$ with a reward model or a deterministic verifier (e.g., `+1` if code passes tests, `0` if it fails).
3. **Group-Relative Advantage:** Standardize each score against the group mean and standard deviation:
   $$A_i = \frac{r_i - \text{mean}(\{r_1, \dots, r_G\})}{\text{std}(\{r_1, \dots, r_G\}) + \epsilon}$$
4. **Policy Update:** Broadcast $A_i$ to every token in output $o_i$ and update $\pi_\theta$ using PPO-style ratio clipping plus an analytical KL term against $\pi_{\text{ref}}$ directly in the loss.

### A concrete GRPO example

Suppose the prompt $q$ is `"Solve 12 × 15 step by step."`, and we sample $G = 4$ completions scored by a math verifier ($1.0$ if the final answer is `180`, $0.0$ otherwise):

| Output | Reasoning & Answer | Verifier Reward ($r_i$) | Group Advantage ($A_i$) |
|---|---|---|---|
| $o_1$ | Valid steps $\to$ `180` | $1.0$ | **$+1.0$** |
| $o_2$ | Arithmetic slip $\to$ `170` | $0.0$ | **$-1.0$** |
| $o_3$ | Alternative valid steps $\to$ `180` | $1.0$ | **$+1.0$** |
| $o_4$ | Skipped step $\to$ `190` | $0.0$ | **$-1.0$** |

1. **Group mean and standard deviation:**
   $$\text{mean}(r) = \frac{1.0 + 0.0 + 1.0 + 0.0}{4} = 0.5, \qquad \text{std}(r) = \sqrt{\frac{0.5^2 + (-0.5)^2 + 0.5^2 + (-0.5)^2}{4}} = 0.5$$
2. **Compute $A_i = \frac{r_i - 0.5}{0.5}$:**
   - Correct outputs ($o_1, o_3$) get $A_i = \frac{1.0 - 0.5}{0.5} = \mathbf{+1.0}$, so every token in those completions is reinforced.
   - Wrong outputs ($o_2, o_4$) get $A_i = \frac{0.0 - 0.5}{0.5} = \mathbf{-1.0}$, so every token in those completions is suppressed.
3. **Bonus property:** If the model already mastered this prompt and all 4 outputs score $1.0$, then $r_i - \text{mean}(r) = 0$, so $A_i = 0$ and the model skips unnecessary weight updates.

By replacing the separate Critic model with group statistics, GRPO cuts ~50% of PPO's model memory overhead and plugs cleanly into programmatic verifiers, which is why it became the most popular choice behind modern reasoning models.

## Process Reward Models (PRMs): grading the steps, not just the answer

Both PPO and GRPO typically rely on **Outcome Reward Models (ORMs)** or final-answer verifiers that only score the *end* of a trajectory. On multi-step reasoning, there are few problems with such scoring system:

1. **unfair credit assignment**: a math error at step 2 ruins the final answer, so the ORM punishes all 10 steps—including the valid reasoning in step 1.
2. **right answer, wrong logic (steps):** if the model hallucinates in the middle but gets lucky at the end, the ORM rewards bad reasoning.

**Process Reward Models (PRMs)** fix this by scoring each logical step $z_1, z_2, \dots, z_K$ individually:

$$r_t = \text{PRM}(x, z_1, z_2, \dots, z_t) \in [0, 1]$$

### Obtaining process labels

Training a PRM requires step-level target labels $y_t$, which are usually obtained in one of two ways:

1. **Human annotation (e.g., PRM800K):** labelers read reasoning chains line by line and mark each step as positive, negative, or neutral. This is accurate, but expensive to scale.
2. **Automated Monte Carlo rollouts (e.g., Math-Shepherd):** from a partial prefix up to step $z_t$, sample $N$ random completions to the end and use the fraction that reach the right final answer as the target label $y_t$, then train the PRM with binary cross-entropy:
   $$\mathcal{L}_{\text{PRM}} = -\sum_{t=1}^{K} \big[ y_t \log r_t + (1 - y_t) \log(1 - r_t) \big]$$

Going through concrete example should make the automated way a bit more intuitive. Suppose the prompt $x$ is *"A store has 20 apples. You buy 3 bags of 4 apples each. How many apples are left?"* (ground-truth answer: `8`), and the model generates two steps:

- **Step 1 ($z_1$):** `"First, 3 bags × 4 apples = 12 apples bought."` (valid)
- **Step 2 ($z_2$):** `"Next, 20 + 12 = 32 apples left."` (mistake: added instead of subtracted)

To automatically label each step without human annotation, we estimate the probability that a prefix leads to the correct final answer by running $N = 4$ rollout completions from it:

- **Labeling Step 1 ($z_1$):** Freeze the prefix `[x, z₁]` and sample $N = 4$ completions to the end.

  > *"A store has 20 apples. You buy 3 bags of 4 apples each. How many apples are left?<br>
  > First, 3 bags × 4 apples = 12 apples bought."*

  - 3 completions finish with `20 - 12 = 8` (correct)
  - 1 completion finishes with `20 + 12 = 32` (wrong)
  - **Target label:** $y_1 = \frac{3}{4} = \mathbf{0.75}$

- **Labeling Step 2 ($z_2$):** Freeze the prefix `[x, z₁, z₂]`—which already commits to the mistake `32 apples left`—and sample $N = 4$ completions to the end.

  > *"A store has 20 apples. You buy 3 bags of 4 apples each. How many apples are left?<br>
  > First, 3 bags × 4 apples = 12 apples bought.<br>
  > Next, 20 + 12 = 32 apples left."*

  - All 4 completions finish with `32` (wrong)
  - **Target label:** $y_2 = \frac{0}{4} = \mathbf{0.0}$

Without a single human labeling a line, the PRM gets clear step-level training targets:

$$(z_1 \to 0.75, \quad z_2 \to 0.0)$$

This captures the intuition directly: $z_1$ is still recoverable (most continuations recover and reach `8`), whereas $z_2$ has locked in the error (no continuation recovers).

Those dense step scores $r_t$ help in two places: during **RL training** (lowering variance in $\hat{A}_t$ and encouraging self-correction) and during **test-time search** (Best-of-$N$ scoring or MCTS/beam search pruning bad branches early).

## RLAIF: scaling feedback with AI judges

Collecting human preference labels doesn't scale well to tens of thousands of edge cases or specialized domains like formal logic and systems engineering. **Reinforcement Learning from AI Feedback (RLAIF)** replaces or augments human labelers with an AI Judge, typically via:

- **constitutional AI:** critique and revise outputs against written principles, then run RL against an AI preference model.
- **iterative self-play:** continuously pit the model against its own generations to produce updated preference data.

![How an AI Judge Labels Preference Data](images/04-rlaif-pipeline.png)

LLM judges have predictable failure modes, so RLAIF pipelines need to pair them with concrete guardrails:

1. **position bias** (favoring slot A over slot B): Evaluate both $(A, B)$ and $(B, A)$, discarding flipped results as ties, and score token log-probabilities directly:
   $$P(A \succ B) = \frac{\exp(\text{logit}_A)}{\exp(\text{logit}_A) + \exp(\text{logit}_B)}$$
2. **verbosity bias** (mistaking length for quality): Subtract an explicit length penalty from the judge reward and track win-rates on length-matched evaluation subsets:
   $$r_{\text{adjusted}}(x, y) = r_{\text{judge}}(x, y) - \alpha \cdot \max(0, |y| - L_{\text{target}})$$
3. **reward hacking & self-preference**: as mentioned before LLMs are prone to reward hacking so we need some means to overcome that. Some know methods are:
   - **use judges from different model families** so a model doesn't just reward its own style.
   - **require reasoning before scoring** (Chain-of-Thought) so the judge explains its choice before picking a winner.
   - **run hard checks first** (JSON schemas, unit tests) to catch broken outputs before the judge even sees them.
   - **audit against humans periodically** using a small human-labeled subset to catch drift.
   - **keep the KL penalty** so the policy can't drift too far from the reference model to chase high judge scores:
     $$-\beta \mathbb{D}_{\text{KL}}(\pi_\theta \parallel \pi_{\text{ref}})$$

---

That's the theoretical part of the RL post-training: from unstable **REINFORCE** updates, to **TRPO's** trust region, to **PPO's** clipped proxy, to **DPO's** offline closed form, to **GRPO's** critic-free rollouts, and finally **PRMs** and **RLAIF** for denser, scalable supervision.

In **Part 2**, we'll move from equations to some concrete examples through real-world preference datasets, rollout generation, and how these pieces look in an actual training loop.
{: .key}
