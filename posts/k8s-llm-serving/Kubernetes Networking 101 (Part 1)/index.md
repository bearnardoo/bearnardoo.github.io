---
layout: post
title: "Kubernetes Networking 101 (Part 1)"
subtitle: "From Linux Namespaces to Services and DNS"
description: "Follow a packet through Kubernetes networking, from Linux namespaces to Services and DNS."
date: 2026-12-23
topic: k8s-llm-serving
topic_label: "K8s LLM Serving"
---


Kubernetes networking confused me for a while.

Linux networking wasn't really the problem. I understood the basics. What took longer was figuring out how all the Kubernetes networking components fit together and which ones were actually responsible for moving packets.

A Pod gets an IP. A Service has another IP. DNS resolves the Service name. There's a CNI plugin configuring the Pod network, maybe kube-proxy handling Services, and iptables or eBPF rules doing the forwarding. If the Pods are on different nodes, traffic might need to go through a tunnel as well.

And somehow a request makes it from one container to another.

The key thing I eventually realized was that Kubernetes isn't replacing Linux networking. Most of the packet handling still happens in the Linux kernel. Kubernetes and its networking components configure the underlying mechanisms and keep them in sync with the cluster state.

Once I stopped thinking of Kubernetes networking as one big system, it became much easier to understand. You can follow the packet, look at the routing and forwarding decisions along the way, and see which component is responsible for each step.

Let's start with a single Pod.

## A Pod is not just a container with an IP

Start with a Linux node.

The host has its own network namespace, containing interfaces like `eth0` and `lo`, routing tables, sockets, and the rest of the host networking stack.

![Inside a single Linux node showing the default host network namespace](images/06-host-network-namespace.png)

On a normal Linux host, two processes trying to bind the same address and port will usually conflict.

Kubernetes runs many workloads on the same node. Those workloads need their own networking resources without forcing every application to use a different port.

Linux network namespaces provide that isolation.

### Network namespaces

A network namespace gives a process its own network stack, including:

- Interfaces
- IP addresses
- Routing tables
- Loopback interface
- Network sockets and port space

![Two separate network namespaces on the same Linux node](images/07-two-network-namespaces.png)

Two namespaces can both have an interface called `eth0`. They can even use the same IP address and both listen on port 8080.

There's no conflict because the interfaces and port space belong to separate network namespaces.

Kubernetes normally gives a Pod one network namespace shared by all its containers. That's why an application container and a sidecar can communicate through `localhost:8080` without going through another network interface.

It also means containers in the same Pod can't independently bind the same port on the same address. They're sharing the same network stack. Two different Pods, on the other hand, can both listen on port 8080.

### How the Pod gets connected

Creating a network namespace gives us isolation, but it doesn't connect the Pod to the node or assign it an IP address.

The networking still needs to be configured.

In a common veth-based setup, the process looks roughly like this:

1. The container runtime creates or prepares the Pod network namespace.
2. The CNI plugin creates a veth pair.
3. One end gets moved into the Pod namespace.
4. The interface inside the Pod is configured as `eth0`.
5. The host-side interface gets connected to a bridge or another networking path.
6. The Pod receives an IP address and routing configuration.

The result might look like this:

![Kubernetes Linux networking architecture showing host network namespace, cni0 bridge, veth pairs, two Pod network namespaces, and host eth0](images/01-linux-namespaces-veth.png)

The Pod has its own network stack, but the node provides the connection to the rest of the network.

Not every CNI uses a Linux bridge. Some configure routes directly, while others use eBPF or different forwarding mechanisms. The interfaces you see on a node depend on the networking implementation.

If you've ever run `ip addr` on a Kubernetes node and wondered where all those veth interfaces came from, here's a simplified example.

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

The host has its own `eth0`, the `cni0` bridge, and the host end of the veth pair. Inside the Pod, we see `lo` and its own `eth0`.

Notice the `@if9` on the Pod interface. It refers to interface index 9 on the other side of the veth pair, which in this example is `veth4a2b8c1d` on the host.

Once you recognize the veth pair, the output starts to make sense.

## Why do some Kubernetes Pods use hostNetwork?

Not every Pod gets its own network namespace.

Some system components, including certain kube-proxy and CNI agent deployments, run with `hostNetwork: true`.

In that case, the Pod uses the node's network namespace. It sees the host's network interfaces and IP addresses, and any ports it binds belong to the host network stack.

This is useful for components that need to interact directly with host networking or be reachable through the node's IP.

One detail worth keeping in mind: `hostNetwork: true` doesn't automatically give a process permission to configure the host's networking.

Network namespaces isolate networking resources. Capabilities and other permissions determine what a process can do with them. A process using the host network namespace still needs the appropriate privileges to modify interfaces, routes, or firewall rules.

## Two nodes. Now what?

Everything so far has been on one node.

Let's add another.

| Node | Node IP | Pod CIDR |
|---|---|---|
| Node 1 | `192.168.1.10` | `10.244.1.0/24` |
| Node 2 | `192.168.1.20` | `10.244.2.0/24` |

The overall Pod network is `10.244.0.0/16`.

Each node gets a smaller range from that network:

- Node 1 gets `10.244.1.0/24`.
- Node 2 gets `10.244.2.0/24`.

A Pod on Node 1 might receive `10.244.1.5`. A Pod on Node 2 might receive `10.244.2.5`.

The cluster needs a way to know which node owns each Pod range and how to reach it.

Kubernetes expects Pods to communicate across nodes without application-level NAT hiding every Pod behind a node IP. The CNI implementation is responsible for providing that connectivity.

## The packet has to leave one node and reach another

Suppose Pod A on Node 1 wants to send a packet to Pod B on Node 2.

Pod A:

`10.244.1.5`

Pod B:

`10.244.2.5`

The packet starts with the destination set to `10.244.2.5`.

Inside Pod A, Linux checks the routing table. The packet leaves through the Pod's virtual interface and enters the host networking path.

The host now needs to figure out how to reach `10.244.2.5`.

The answer depends on the CNI. The next hop might be a tunnel endpoint, a node router, or another forwarding mechanism.

Two common approaches are overlay networking and direct routing.

### Overlay networking

An overlay wraps the original Pod packet inside another packet.

The inner packet still has the Pod addresses:

`10.244.1.5 -> 10.244.2.5`

The outer packet uses the node addresses:

`192.168.1.10 -> 192.168.1.20`

The physical network only needs to know how to route traffic between the nodes.

![Kubernetes overlay networking diagram showing an inner Pod IP packet encapsulated inside an outer Node IP packet and decapsulated on Node 2](images/02a-vxlan-overlay.png)

When the packet reaches Node 2, the tunnel endpoint removes the outer header and forwards the original packet toward Pod B.

VXLAN and Geneve are two common tunnel protocols.

VXLAN adds a tunnel header and a VNI that identifies the virtual network. Geneve supports additional metadata in tunnel options, which can be useful for networking implementations that need to carry policy or identity information.

The physical network doesn't need to know about every Pod CIDR. That's one reason overlays work well on top of ordinary cloud networks and existing data center infrastructure.

The downside is encapsulation overhead. Extra headers reduce the effective MTU unless the network accounts for them. Encapsulation and decapsulation can also add CPU overhead, depending on the implementation and traffic volume.

### Direct routing with BGP

The other approach is to route Pod traffic directly across the network.

The packet keeps its original Pod IPs:

`10.244.1.5 -> 10.244.2.5`

The network needs routes telling it where those Pod CIDRs live.

For example:

Node 1 advertises:

`10.244.1.0/24`

Node 2 advertises:

`10.244.2.0/24`

BGP, the Border Gateway Protocol, can exchange those routes between nodes and physical routers.

Calico is one implementation that can use BGP for this.

![Kubernetes BGP direct routing diagram showing nodes advertising Pod CIDR routes to a router with no encapsulation](images/02b-bgp-direct-routing.png)

There's no tunnel header, so you can use the underlying network MTU without accounting for encapsulation overhead. Packet captures on the physical network also show the actual Pod addresses.

The tradeoff is infrastructure. The network needs to support the required routing, which might mean configuring physical routers or making sure the network can handle the Pod CIDRs being advertised.

## What about traffic leaving the cluster?

Pod-to-Pod traffic inside the cluster is one thing. Traffic going to the internet is another.

Imagine a Pod sends a packet to `8.8.8.8`.

The source address is:

`10.244.1.5`

Public networks generally don't know how to route replies to private Pod addresses. The cluster needs a way to make that traffic reachable from outside.

One common solution is SNAT.

The packet leaves Node 1 with its source rewritten to:

`192.168.1.10`

The node keeps track of the translation in conntrack, Linux's connection tracking table. Conntrack records the original and translated address and port information so reply packets can be matched to the connection.

When the reply comes back to `192.168.1.10`, the kernel looks up the connection and reverses the translation. The destination becomes `10.244.1.5` again.

The packet can then be delivered to the original Pod.

This is commonly implemented using masquerading rules, although the exact behavior depends on the CNI and cluster configuration.

## Services: the Pod IP problem

Pod IPs aren't stable.

A Pod might get a new address when it's recreated. During a rollout or autoscaling event, the number of Pods behind an application can change constantly.

Having every client keep track of those addresses would be a mess.

A Kubernetes Service gives a group of Pods a stable virtual IP and a name clients can use.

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

When you apply this Service, Kubernetes assigns it a stable IP called a `ClusterIP`, for example `10.96.0.100`.

That address stays the same as long as the Service exists, even if the Pods behind it keep getting replaced.

Clients send traffic to `10.96.0.100:80`, the Service port. The networking implementation forwards it to port `9376`, the `targetPort`, on one of the matching backend Pods.

The ClusterIP isn't normally attached to a real network interface. It's a virtual address implemented through forwarding rules programmed on the nodes.

Depending on the cluster, those rules might use iptables, IPVS, or eBPF.

This explains why you can connect to an IP that doesn't actually belong to an interface. The networking implementation intercepts the traffic and forwards it to a backend.

### Where does Kubernetes keep the backend list?

The Service object doesn't forward packets itself.

Controllers watch Kubernetes resources and keep the backend information updated. For a normal selector-based Service, the EndpointSlice controller identifies matching Pods and creates `EndpointSlice` objects containing endpoint addresses, ports, and readiness-related information.

You can inspect them:

```bash
kubectl get endpointslices \
  -l kubernetes.io/service-name=my-backend
```

EndpointSlices split endpoint information into smaller objects instead of putting every backend into one large list. This makes endpoint information easier to manage and distribute, especially for Services with large numbers of backends.

### How the Service IP actually works

On a typical Linux cluster using kube-proxy in iptables mode, the flow looks roughly like this:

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

The backend is normally selected when a new connection or flow is established, depending on the implementation.

For a TCP connection, that means the backend stays associated with the connection instead of being selected independently for every packet.

When the backend replies, conntrack handles the reverse translation so the client sees the Service IP as the source.

The client doesn't need to know which Pod handled the request.

## kube-proxy isn't the only way to do this

Service forwarding can be implemented in different ways. The main differences are how rules are stored, how packets are matched, and how backends are selected.

![Comparison of iptables O(N) linear rule scanning, IPVS O(1) hash tables, and eBPF O(1) kernel maps](images/04-iptables-vs-ipvs-ebpf.png)

### iptables mode

iptables is the traditional kube-proxy implementation on Linux.

`kube-proxy` watches Service and EndpointSlice changes and programs Netfilter rules on the nodes.

For locally generated traffic, packets can pass through `nat/OUTPUT`. Traffic arriving from outside the node commonly passes through `nat/PREROUTING`.

The rules identify the Service IP and port, choose a backend, and apply DNAT.

As the number of Services and endpoints grows, kube-proxy has more rules to manage. Updates can become expensive, and packet matching can involve traversing multiple rules.

For backend selection, kube-proxy traditionally uses a sequence of probabilistic rules to distribute new connections among endpoints.

### IPVS

IPVS (IP Virtual Server) is a Layer 4 load balancer implemented in the Linux kernel.

Instead of relying entirely on long chains of iptables rules, it maintains virtual service, connection, and real-server structures using kernel data structures designed for efficient lookup.

It also supports scheduling algorithms such as:

- Round Robin
- Least Connections
- Weighted Round Robin

### eBPF

Some modern networking implementations use eBPF for Service traffic.

Instead of processing a large collection of traditional iptables rules, the datapath can perform lookups directly in kernel data structures.

Depending on the CNI configuration, it can handle:

- Service load balancing
- Pod routing
- NetworkPolicy enforcement
- Connection tracking
- Some host networking and external traffic handling

If the CNI implements Service load balancing itself, kube-proxy may not be needed.

## Getting traffic into the cluster

ClusterIP is the default Service type. It's designed for traffic inside the cluster.

If external clients need to reach an application, Kubernetes has other Service types.

### NodePort

NodePort exposes a Service on a static port across the nodes.

A client can connect to:

`192.168.1.10:30080`

The networking implementation forwards traffic toward the Service's backend Pods.

The Service still has a ClusterIP underneath.

NodePort is useful for simple external access or when another load balancer is already in front of the cluster.

![NodePort Service forwarding external traffic on port 30080 to ClusterIP and backend Pods](images/08-nodeport-service.png)

### LoadBalancer

LoadBalancer builds on top of the Service abstraction and asks the infrastructure provider or a supported load-balancer implementation to provision an external load balancer.

Examples include a cloud controller in a cloud environment or MetalLB on bare metal.

For both NodePort and LoadBalancer, `externalTrafficPolicy: Cluster` is the default. It allows a node to forward incoming traffic to a Pod on another node, potentially adding another hop and applying SNAT.

Setting `externalTrafficPolicy: Local` keeps traffic on the receiving node and preserves the client IP, but only local endpoints can receive that traffic.

![LoadBalancer Service forwarding public traffic through an external load balancer to NodePorts and backend Pods](images/09-loadbalancer-service.png)

## DNS: the part that makes Services convenient

Using a Service IP like `10.96.0.100` everywhere isn't particularly convenient.

Kubernetes gives Services DNS names so applications can connect using something like:

`my-app.default.svc.cluster.local`

Most clusters use CoreDNS for this.

CoreDNS runs as Pods and is exposed through a ClusterIP Service commonly named `kube-dns`. It watches Kubernetes resources and serves DNS records for Services and other supported cluster names.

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

This tells the resolver where to send DNS requests and which search suffixes to try.

If the Pod is in the `default` namespace, a lookup for:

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

This can be surprising when debugging DNS traffic. An application might be looking up an external hostname, but packet captures show several queries with Kubernetes search suffixes attached.

The extra lookups can add latency and unnecessary DNS traffic, particularly when applications make frequent external DNS requests.

### What does a Service name resolve to?

CoreDNS answers differently depending on whether the Service has a ClusterIP or not.

| Type | Example | DNS Answer | What happens next |
|---|---|---|---|
| ClusterIP Service | `my-backend.default.svc.cluster.local` | `10.96.0.100` | Client connects to the virtual IP, and Kubernetes forwarding rules pick a backend Pod. |
| Headless Service | `my-db.default.svc.cluster.local` | `10.244.1.5`, `10.244.2.8` | No Service IP or DNAT. Client gets the Pod IPs directly. |

With a normal ClusterIP Service, you don't care which Pod answers. DNS gives you one stable virtual IP, and kube-proxy or the CNI handles picking a backend Pod behind the scenes.

That works well for stateless applications where replicas are interchangeable.

A headless Service turns off the virtual IP by setting:

```yaml
clusterIP: None
```

Because there's no virtual IP to return, CoreDNS replies with the real IPs of the ready Pods matching the Service selector.

This is useful when the client needs to communicate with individual Pods directly, such as StatefulSets or databases where one instance may be the primary and others are replicas.

## NodeLocal DNSCache

In larger clusters, you may encounter NodeLocal DNSCache.

Instead of sending every DNS query across the network to the central CoreDNS Service, a local DNS cache runs on each node.

It's commonly deployed as a DaemonSet and listens on a local address such as:

`169.254.20.10`

A Pod sends its DNS request to the local cache.

If the answer is already cached, the response comes back without another request across the cluster network. Otherwise, the cache forwards the request upstream to CoreDNS.

![CoreDNS vs NodeLocal DNSCache architecture diagram showing local node DNS caching and upstream CoreDNS lookups](images/05-coredns-vs-nodelocal-cache.png)

This reduces DNS traffic going through the central Service and can help with latency and resilience during periods of high query volume.

## The way I think about Kubernetes networking now

The confusing part of Kubernetes networking is that several abstractions sit on top of each other.

A Pod IP belongs to a network namespace. The CNI connects that namespace to the node and provides the Pod network. Routes or tunnels get traffic between nodes.

A Service IP is different. It's a virtual address implemented through forwarding rules, with backend information maintained through Kubernetes resources and controllers.

DNS adds another layer by letting applications use names instead of addresses.

When something breaks, I try to work through those layers separately.

Can the Pod reach its local gateway? Does the node have a route to the destination Pod CIDR? Is the Service's EndpointSlice populated? Are the forwarding rules correct? Does DNS return the address you expect?

Debugging gets a lot easier once you know which layer to look at.

In Part 2, I'll cover Ingress and Gateway API, and how they fit on top of the networking we've just looked at.
