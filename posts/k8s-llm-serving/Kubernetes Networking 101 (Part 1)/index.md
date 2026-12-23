# Kubernetes Networking 101 (Part 1): From Linux Namespaces to Services and DNS

Kubernetes networking confused me for a while.

Not because any one part was particularly complicated. Linux networking makes sense once you spend enough time with it. The annoying part is that Kubernetes has about six different things involved in what looks like one simple operation.

A Pod gets an IP. A Service has another IP. DNS resolves the Service name. Somewhere there's a CNI plugin, maybe kube-proxy, probably some iptables or eBPF rules, and if the Pods are on different nodes, maybe a tunnel too.

And somehow a request makes it from one container to another.

The useful thing to understand is that Kubernetes isn't replacing Linux networking. Most of the actual packet handling still happens in the Linux kernel. Kubernetes and its networking components configure the pieces and keep them updated.

Once you stop thinking of Kubernetes networking as one giant mechanism, it gets easier to follow.

Let's start with one Pod. Then we'll add another node, Services, DNS, and the stuff that tends to break.

## Linux networking 101

Before we get into K8s related concepts, here is a short breakdown of core Linux networking components so the rest of the post will be easier to follow.

### IP addresses and CIDR

An IP address identifies a network interface. For IPv4, it's four octets separated by dots:

`192.168.1.10`

A subnet describes a range of addresses that belong to a network.

You'll commonly see private ranges used inside Kubernetes:

- `10.0.0.0/8`
- `172.16.0.0/12`
- `192.168.0.0/16`

These aren't publicly routable by default, which makes them convenient for internal networks.

CIDR is the shorthand used to describe address ranges.

For example:

`10.244.1.0/24`

The `/24` means the first 24 bits identify the network. The remaining 8 bits are available for addresses within that range.

A `/24` contains 256 total addresses since 32 - 24 = 8 and 2**8 = 256. Following the same logic `/16` contains 65,536.

The smaller the number after the slash, the bigger the range.

### Routing tables

Linux doesn't just send every packet wherever it wants. It checks the routing table to decide where the packet should go.

Run this on a node:

```bash
ip route
```

You might see something like:

```text
10.244.1.0/24 dev cni0 scope link
default via 192.168.1.1 dev eth0
```

This says traffic for `10.244.1.0/24` should go through `cni0`.

Everything else that matches the default route goes toward `192.168.1.1` using `eth0`.

That's the simple version. A real node running Calico, Cilium, or an overlay network can have a lot more routes and interfaces.

### Linux bridges and veth pairs

A Linux bridge is basically a virtual Ethernet switch in the kernel.

You can connect virtual interfaces to it, and those interfaces can exchange Ethernet frames as if they were connected to a physical switch.

A veth pair is more like a virtual Ethernet cable. Send a packet through one end and it appears at the other.

They are mainly used to connect a Pod's own internal network namespace to the host's.

### NAT and conntrack

NAT changes packet addresses as traffic passes through the network.

There are two common forms:

- SNAT changes the source address.
- DNAT changes the destination address.

Kubernetes networking uses DNAT in many implementations to turn a Service IP into a real backend Pod IP.

SNAT is commonly used when a Pod sends traffic outside the cluster and the external network can't route replies directly to the Pod address.

Linux uses conntrack (connection tracking) to remember these translations. Without that state, reply packets would not have a way to know how to get back to the original connection.

### Layers 2, 3, 4 and iptables

Networking protocols are usually grouped into layers:

- Layer 2 (Data Link) moves frames on one local link using MAC addresses.
- Layer 3 (Network) routes packets across subnets using IP addresses.
- Layer 4 (Transport) uses TCP or UDP ports to separate processes on a machine.

`iptables` is the Linux CLI tool that configures Netfilter, the kernel's packet filtering and rewriting system. It organizes rules into tables (like `filter` to allow or drop packets and `nat` for SNAT/DNAT) and chains that run at different stages of a packet's path.

### DNS

DNS lets applications use names instead of hardcoded IPs.

K8s uses DNS for Service discovery. As a result, a Service might be reachable using a name like:

`my-backend.default.svc.cluster.local` instead of using IP addresses that are not human-friendly.

### CNI

Container Network Interface is the interface Kubernetes uses to delegate Pod network setup to a networking plugin.

A CNI might assign Pod IPs, create interfaces, configure routes, set up tunnel endpoints, or enforce network policies (`NetworkPolicy` objects are Kubernetes firewall rules that control which Pods can talk to which Pods and ports).

This is important because K8s doesn't implement all the packet forwarding needed to connect Pods by itself. It delegates that to the CNI.

## A Pod is not just a container with an IP

Let's start with a single Linux node.

The host has its own network namespace. That namespace contains interfaces like `eth0` and `lo`, routing tables, sockets, and the rest of the host networking stack.

![Inside a single Linux node showing the default host network namespace](images/06-host-network-namespace.png)

If two processes try to bind the same address and port, one will usually fail.

K8s needs a way for lots of workloads to use the same ports without stepping on each other.

Linux network namespaces solve much of that problem.

### Network namespaces

A network namespace gives a process its own network stack.

It has its own:

- Interfaces
- IP addresses
- Routing tables
- Loopback interface
- Network sockets and port space

![Two separate network namespaces on the same Linux node](images/07-two-network-namespaces.png)

So two different namespaces can both have an interface called `eth0`. They can even use the same IP address and both listen on port 8080.

They don't conflict because they're in separate network namespaces.

Kubernetes normally gives a Pod one network namespace shared by all the containers inside it. So if a Pod contains an application container and a sidecar, they can talk to each other using `localhost:8080` since they're sharing the same network stack.

It also means two containers in the same Pod can't independently bind the same port, while two different Pods can both listen on 8080.

### How the Pod gets connected

Creating a network namespace doesn't automatically connect it to the node's network.

Something has to provide that connection.

In a common veth-based setup, the process looks roughly like this:

1. The container runtime creates or prepares the Pod network namespace.
2. The CNI plugin creates a veth pair.
3. One end gets moved into the Pod namespace.
4. The interface inside the Pod is configured as `eth0`.
5. The host-side interface gets connected to a bridge or another networking path.
6. The Pod receives an IP address and routing configuration.

The result might look like this:

![Kubernetes Linux networking architecture showing host network namespace, cni0 bridge, veth pairs, two Pod network namespaces, and host eth0](images/01-linux-namespaces-veth.png)

The Pod has its own network stack, but the node is providing the path out of it.

The details change depending on the CNI. Some use a Linux bridge while others configure routes directly or use eBPF to forward traffic.

If you inspect a node, you'll often find interfaces and routes that make more sense once you know which Pod they connect to.

Here is an example of how the interfaces and routes look side by side on a node and inside a Pod:

```text
# On the node (host network namespace)
$ ip addr show
2: eth0: <BROADCAST,MULTICAST,UP,LOWER_UP>
    inet 192.168.1.10/24 brd 192.168.1.255 scope global eth0
3: cni0: <BROADCAST,MULTICAST,UP,LOWER_UP>
    inet 10.244.1.1/24 brd 10.244.1.255 scope global cni0
9: veth4a2b8c1d@if2: <BROADCAST,MULTICAST,UP,LOWER_UP> master cni0 state UP

$ ip route
default via 192.168.1.1 dev eth0
10.244.1.0/24 dev cni0 proto kernel scope link src 10.244.1.1
10.244.2.0/24 via 10.244.2.0 dev flannel.1 onlink

# Inside the Pod (Pod network namespace)
$ ip addr show
1: lo: <LOOPBACK,UP,LOWER_UP>
    inet 127.0.0.1/8 scope host lo
2: eth0@if9: <BROADCAST,MULTICAST,UP,LOWER_UP>
    inet 10.244.1.5/24 brd 10.244.1.255 scope global eth0

$ ip route
default via 10.244.1.1 dev eth0
10.244.1.0/24 dev eth0 proto kernel scope link src 10.244.1.5
```

- **Host namespace:** `eth0` (`192.168.1.10/24`), the `cni0` bridge (`10.244.1.1/24`), and the host side of the veth pair (`veth4a2b8c1d@if2`, attached to `cni0`).
- **Pod namespace:** `lo` (`127.0.0.1/8`) and the Pod side of the veth pair (`eth0@if9`, `10.244.1.5/24`). The `@if9` points back to interface index `9` (`veth4a2b8c1d`) on the host.

## Why do some Kubernetes Pods use hostNetwork?

Not every Pod gets a separate network namespace.

Some system components, including certain kube-proxy and CNI agent deployments, use the host's network namespace.

It sees the node's network interfaces and IP addresses, and any ports it binds belong to the host network stack.


The main reason behind this is that such components may need to work directly with the host's network configuration or be reachable through the node's IP. Because routing tables and `iptables` rules are scoped to a single network namespace, `kube-proxy` and CNI agents couldn't configure the node's networking from inside an isolated Pod namespace. Using the host network namespace makes that simpler.

It is worth mentioning that setting `hostNetwork: true` in the configuration doesn't automatically give a process every privilege it needs to configure networking. Capabilities and permissions still matter.

## Two nodes. Now what?

Let's add another node.

| Node   | Node IP        | Pod CIDR        |
| ------ | -------------- | --------------- |
| Node 1 | `192.168.1.10` | `10.244.1.0/24` |
| Node 2 | `192.168.1.20` | `10.244.2.0/24` |

The overall Pod network is:

`10.244.0.0/16`

Each node gets a smaller range from that network.

Node 1 gets `10.244.1.0/24`.

Node 2 gets `10.244.2.0/24`.

A Pod on Node 1 might receive `10.244.1.5`. A Pod on Node 2 might receive `10.244.2.5`.

This gives the network a way to identify which node owns a particular Pod range.

Kubernetes expects Pods to be able to communicate across nodes without application-level NAT hiding every Pod behind a node IP. The CNI plugin is responsible for making that happen.

## The packet has to leave one node and reach another

Suppose Pod A on Node 1 wants to send something to Pod B on Node 2.

Pod A:

`10.244.1.5`

Pod B:

`10.244.2.5`

The packet starts out with the destination set to `10.244.2.5`.

Inside Pod A, Linux checks the routing table. The packet leaves through the Pod's virtual interface (`eth0`) and enters the host networking path.

Now the host needs to figure out how to reach `10.244.2.5`.

This is where the CNI's implementation matters.

There are two common approaches: overlay networking and direct routing.

### Overlay networking

An overlay wraps the original Pod packet inside another packet.

The inner packet still has the Pod addresses:

`10.244.1.5 -> 10.244.2.5`

But the outer packet uses the node addresses:

`192.168.1.10 -> 192.168.1.20`

The physical network only needs to know how to route traffic between the nodes.

When the packet reaches Node 2, the tunnel endpoint removes the outer header and forwards the original packet toward Pod B.

![Kubernetes overlay networking diagram showing an inner Pod IP packet encapsulated inside an outer Node IP packet and decapsulated on Node 2](images/02a-vxlan-overlay.png)

The best-known options are either `VXLAN` or `Geneve`. `VXLAN` adds a tunnel header and a VNI that identifies the virtual network. `Geneve` supports additional metadata in tunnel options, which can be useful for networking implementations that need to carry policy or identity information.

The nice thing about overlays is that the physical network doesn't need to know about every Pod CIDR.

You can run them on top of ordinary cloud networks or existing data center infrastructure without having to advertise every Pod range to the physical routers.

The biggest tradeoff is overhead. Encapsulation adds headers, which reduces the effective MTU (maximum transmission unit) unless the network accounts for it. It can also add CPU cost when packets are encapsulated and decapsulated.

### Direct routing with BGP

The other option is to route Pod traffic directly across the network. In this case, the packet keeps its original Pod IPs:

`10.244.1.5 -> 10.244.2.5`

The network needs routes telling it where those Pod CIDRs live.

For example, Node 1 advertises:

`10.244.1.0/24`

Node 2 advertises:

`10.244.2.0/24`

BGP, the Border Gateway Protocol, can exchange those routes between nodes and physical routers.

Calico is one implementation that can use BGP for this.

![Kubernetes BGP direct routing diagram showing nodes advertising Pod CIDR routes to a router with no encapsulation](images/02b-bgp-direct-routing.png)

The main advantage is that there's no tunnel header. You can use the underlying MTU, and packet captures on the physical network show the actual Pod addresses.

The downside is that the infrastructure has to support the required routing. In a bare-metal environment where you control the routers, this can be a good fit. In a cloud environment where you can't freely advertise arbitrary routes, an overlay or cloud-specific routing integration is often easier.

## What about traffic leaving the cluster?

Inside the cluster, Pod IPs can be routed between nodes. Outside the cluster, things are a little different.

Imagine a Pod sends a packet to:

`8.8.8.8`

The source address is:

`10.244.1.5`

If the destination replies, the public network needs to know how to route the reply back to `10.244.1.5` and since private Pod addresses aren't automatically advertised to the internet it is not feasible. In order to make that happen, nodes commonly perform `SNAT`.

The packet leaves Node 1 with its source rewritten to:

`192.168.1.10`

The node keeps track of the translation in conntrack (Linux's connection tracking table, which stores the original and translated IP/port pairs for active connections so reply packets can be matched and rewritten back).

When the reply comes back to `192.168.1.10`, the kernel looks up the connection and reverses the translation. The destination becomes `10.244.1.5` again.

The packet can then be delivered to the original Pod. This is commonly implemented using masquerading rules, although the exact behavior depends on the CNI and cluster configuration.

## Services: the Pod IP problem

Pod IPs aren't stable. When a Pod gets recreated, it typically receives a new address. During a rollout or autoscaling event, the number of Pods behind an application can change constantly. Having every client keep track of those addresses would be a mess.

A `Service` gives a group of Pods a stable virtual IP and a name clients can use.

For example:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: my-backend
spec:
  selector:
    app: backend
  ports:
    - protocol: TCP
      port: 80
      targetPort: 9376
```

When you apply this Service, Kubernetes assigns it a stable IP (called a `ClusterIP`), for example `10.96.0.100`. That IP doesn't change as long as the Service exists, even if the Pods behind it keep getting replaced.

Clients always send traffic to `10.96.0.100:80` (the `port` field), and Kubernetes forwards it to port `9376` (`targetPort`) on one of the matching backend Pods. Unlike a Node IP or a Pod IP, `10.96.0.100` isn't attached to any real network interface. It only exists as rules programmed on the nodes (for example, in `iptables`, `IPVS`, or `eBPF`) that intercept traffic sent to that address and redirect it to a healthy Pod.

### Where does Kubernetes keep the backend list?

The Service object doesn't directly forward packets. Controllers watch Kubernetes resources and keep the backend information updated. For a normal selector-based `Service`, the `EndpointSlice` controller identifies matching Pods and creates `EndpointSlice` objects containing endpoint addresses, ports, and readiness-related information.

You can inspect them:

```bash
kubectl get endpointslices \
  -l kubernetes.io/service-name=my-backend
```

EndpointSlices split the endpoint information into smaller pieces, making it easier to update and distribute in the scenario of Services having very large numbers of backends.

### How the Service IP actually works

On a typical Linux cluster using `kube-proxy` in iptables mode, the flow looks roughly like this:

1. A client sends a packet to `10.96.0.100:80`.
2. The packet reaches the node's networking stack.
3. A Service rule matches the destination IP and port.
4. A backend Pod is selected.
5. DNAT changes the destination to the backend IP and port.
6. The packet is routed toward that Pod.
7. Conntrack remembers the translation so the reply can be handled correctly.

The destination might change from:

`10.96.0.100:80`

to:

`10.244.2.8:9376`

![Kubernetes Service ClusterIP, EndpointSlice controller, kube-proxy, DNAT, and conntrack reverse-NAT flow](images/03-service-endpointslice-dnat.png)

The backend is normally selected when a new connection or flow is established, depending on the implementation. For a TCP connection, that means the backend stays associated with the connection instead of being selected independently for every packet.

When the backend replies, conntrack handles the reverse translation so the client sees the Service IP as the source. The client doesn't need to know which Pod handled the request.

## kube-proxy isn't the only way to do this

Service forwarding can be implemented in a few different ways.

The main differences are how rules are stored, how packets are matched, and how the backend gets selected.

![Comparison of iptables O(N) linear rule scanning, IPVS O(1) hash tables, and eBPF O(1) kernel maps](images/04-iptables-vs-ipvs-ebpf.png)

### iptables mode

iptables is the traditional kube-proxy implementation on Linux. `kube-proxy` watches `Service` and `EndpointSlice` changes and programs `Netfilter` rules on the nodes.

For locally generated traffic, packets can pass through `nat/OUTPUT`. For traffic arriving from outside the node, they commonly pass through `nat/PREROUTING`. The rules identify the Service IP and port, choose a backend, and apply DNAT.

The downside is the size and complexity of the rule set. As the number of Services and endpoints grows, `kube-proxy` has more rules to manage. Updates can become expensive, and packet matching can involve traversing multiple rules.

For backend selection, kube-proxy traditionally uses a sequence of probabilistic rules to distribute new connections among endpoints.

### IPVS

`IPVS` (IP Virtual Server) is a Layer 4 load balancer implemented in the Linux kernel. Instead of relying entirely on long chains of iptables rules, it uses hash tables to maintain and look up its virtual service, active connection, and real-server structures in **O(1)** average time.

Additionally, it supports scheduling algorithms such as:

- Round Robin
- Least Connections
- Weighted Round Robin


### eBPF

Some modern networking implementations use `eBPF` for Service traffic.

Instead of processing a large collection of traditional iptables rules, the datapath can perform lookups directly in kernel data structures.

Depending on the CNI configuration, it can handle:

- Service load balancing
- Pod routing
- NetworkPolicy enforcement
- Connection tracking
- Some host networking and external traffic handling

If the CNI implements Service load balancing itself, kube-proxy may not be needed.

## Getting traffic into the cluster

ClusterIP is the default Service type. It's designed for traffic inside the cluster. If external clients need to reach an application, Kubernetes has other Service types.

### NodePort

NodePort exposes a Service on a static port across the nodes.

A client can connect to:

`192.168.1.10:30080`

The networking implementation forwards traffic toward the Service's backend Pods.

The Service still has a ClusterIP underneath.

NodePort is useful for simple external access or when another load balancer is already in front of the cluster.

![NodePort Service forwarding external traffic on port 30080 to ClusterIP and backend Pods](images/08-nodeport-service.png)

### LoadBalancer

LoadBalancer builds on top of the Service abstraction and asks the infrastructure provider or a supported load-balancer implementation (like a cloud controller, or MetalLB on bare metal) to provision an external load balancer.

For both `NodePort` and `LoadBalancer`, `externalTrafficPolicy: Cluster` (the default) lets a node forward incoming traffic to a Pod on another node (which adds a hop and applies SNAT), while `Local` keeps traffic on the receiving node and preserves the client IP.

![LoadBalancer Service forwarding public traffic through an external load balancer to NodePorts and backend Pods](images/09-loadbalancer-service.png)

## DNS: the part that makes Services convenient

Using a Service IP like `10.96.0.100` everywhere isn't very convenient. Kubernetes gives Services `DNS` names so applications can connect using something like:

`my-app.default.svc.cluster.local`

Most clusters use CoreDNS for this. CoreDNS runs as Pods and is exposed through a ClusterIP Service commonly named `kube-dns`. It watches Kubernetes resources and serves DNS records for Services and other supported cluster names.

### What the Pod sees

When kubelet starts a Pod, it configures the Pod's DNS settings based on the cluster configuration and the Pod's `dnsPolicy` or `dnsConfig`.

Inside the Pod, you might see something like:

```bash
kubectl exec -it my-pod -- cat /etc/resolv.conf
```

Output:

```text
nameserver 10.96.0.10
search default.svc.cluster.local svc.cluster.local cluster.local
options ndots:5
```

This tells the resolver where to send DNS requests and which search suffixes to try. If the Pod is in the `default` namespace, a lookup for:

`my-backend`

can be expanded to:

`my-backend.default.svc.cluster.local`

The resolver doesn't necessarily send only one query. Depending on the name and resolver configuration, it can try several variations.

### ndots:5 is worth knowing about

This setting catches people off guard.

With:

```text
options ndots:5
```

the resolver treats names with fewer than five dots as candidates for search-suffix expansion.

For example, if an application looks up:

`api.example.com`

the resolver may first try:

`api.example.com.default.svc.cluster.local`

then:

`api.example.com.svc.cluster.local`

then:

`api.example.com.cluster.local`

before querying the name as written.

The practical takeaway point is that an external hostname can generate several DNS queries before the final lookup succeeds. If your application makes lots of external DNS requests, this can add latency and unnecessary traffic.

### What does a Service name resolve to?

CoreDNS answers differently depending on whether the Service has a `ClusterIP` or not.

| Type              | Example                                | DNS Answer                 | What happens next |
| ----------------- | -------------------------------------- | -------------------------- | ----------------- |
| ClusterIP Service | `my-backend.default.svc.cluster.local` | `10.96.0.100` (one IP)     | Client connects to `10.96.0.100`, and Kubernetes (DNAT) picks a Pod for it. |
| Headless Service  | `my-db.default.svc.cluster.local`      | `10.244.1.5`, `10.244.2.8` | No Service IP and no DNAT. Client gets every ready Pod IP directly. |

With a normal **ClusterIP Service**, you don't care which Pod answers. DNS gives you one stable virtual IP (`10.96.0.100`), and `kube-proxy` (or your CNI) handles picking a backend Pod behind the scenes. That works well for stateless apps where every replica is interchangeable.

A **headless Service** turns that off by setting:

```yaml
clusterIP: None
```

Because there is no virtual IP to return, CoreDNS replies with the real IP of every ready Pod matching the Service selector. You use this when the client actually needs to talk to specific Pods directly, like `StatefulSets` or databases where one node is the primary and others are replicas.

## NodeLocal DNSCache

In larger clusters, you may encounter NodeLocal DNSCache.

Instead of sending every DNS query across the network to the central CoreDNS Service, a local DNS cache runs on each node.

It's commonly deployed as a DaemonSet and listens on a local address such as:

`169.254.20.10`

A Pod sends its DNS request to the local cache. If the answer is already cached, the response can come back without sending another request across the cluster network. If the cache doesn't have the answer, it forwards the request upstream to CoreDNS. This can reduce DNS latency, improve resilience during periods of high query volume, and reduce pressure on central DNS components.

![CoreDNS vs NodeLocal DNSCache architecture diagram showing local node DNS caching and upstream CoreDNS lookups](images/05-coredns-vs-nodelocal-cache.png)

## The way I think about Kubernetes networking now

I don't think of it as one Kubernetes networking system anymore. It's a bunch of components doing different jobs.

- Linux network namespaces give Pods their own network stacks.
- Veth pairs, bridges, routing tables, and other kernel networking features connect those stacks to the node.
- CNI handles Pod network setup and provides the network path between Pods and nodes.
- Kubernetes Services provide stable virtual addresses.
- kube-proxy or another networking implementation programs the actual forwarding behavior.
- CoreDNS gives applications names to use instead of hardcoding IP addresses.
- conntrack keeps track of translated flows so replies can find their way back.

That's basically the mental model.

When a connection fails, instead of saying "Kubernetes networking is broken," I can ask a few more useful questions:

- Did the Pod get an IP?
- Is the route correct?
- Can the packet leave the namespace?
- Does the node know how to reach the destination Pod CIDR?
- Is a tunnel involved?
- Is Service DNAT working?
- Does the Service have ready endpoints?
- Is DNS returning the right address?
- Is something dropping the packet along the way?

You don't need to know every detail of every CNI to start narrowing things down.

And honestly, that's the point. Once you know which component is responsible for each part, networking stops looking like one big black box.

In Part 2, I'll cover Ingress and Gateway API on top of these basics.
