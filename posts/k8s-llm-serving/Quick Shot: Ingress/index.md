---
layout: post
title: "Quick Shot: Ingress"
subtitle: "From Layer 4 Services to Layer 7 HTTP Routing"
description: "How Kubernetes Ingress exposes internal Services to external traffic, what the Ingress Controller actually does, and how a request flows through it."
date: 2026-12-26
topic: k8s-llm-serving
topic_label: "K8s LLM Serving"
---


In the [previous post](/posts/k8s-llm-serving/Kubernetes%20Networking%20101%20%28Part%201%29/), I talked about the basics of Kubernetes networking. One of the sections covered `Service`, the object that gives internal Pods a stable IP inside the cluster.

As you work more with Kubernetes, a new problem arises. `ClusterIP` Services are only reachable from within the cluster. So how can external clients and users call them in a secure and safe manner?

The most straightforward idea would be to put a `LoadBalancer` (L4 or L7) in front of each Service. But in a real production scenario, where a company can have hundreds or thousands of Services, the cost of that solution would be exceptionally high. So that option goes out the window.

One of the solutions to this problem is `Ingress`. It provides a single entry point for external traffic (typically placed right behind a single load balancer) and routes traffic to individual Services either via hostname or URL paths.
{: .key}

## Ingress: Main Function

The main task of `Ingress` is to expose HTTP and HTTPS routes from outside the cluster to `Services` within the cluster. You can specify rules that match incoming requests by host or path and point them to the backend Services where traffic should be routed.

![Comparison of multiple Layer 4 LoadBalancer Services versus a single Layer 7 Ingress entry point](images/01-l4-service-vs-l7-ingress.png)

Instead of paying for a separate external load balancer and public IP for every application, you expose one entry point and let `Ingress` fan traffic out to your internal `ClusterIP` Services.

Here is what a minimal `Ingress` manifest looks like:

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: app-ingress
  namespace: default            # Must match the namespace of the target Services and TLS Secret
spec:
  ingressClassName: nginx       # Selects which Ingress Controller handles this resource
  tls:
  - hosts:                      # Hostnames covered by the TLS certificate
    - api.example.com
    - web.example.com
    secretName: example-tls     # kubernetes.io/tls Secret containing tls.crt and tls.key
  rules:
  - host: api.example.com       # Match requests with Host: api.example.com
    http:
      paths:
      - path: /v1
        pathType: Prefix        # Matches /v1, /v1/, /v1/chat (segment-based, not /v10)
        backend:
          service:
            name: llm-api       # Target Service name (discovers Pods via its EndpointSlice)
            port:
              number: 8000      # Target Service port
      - path: /healthz
        pathType: Exact         # Matches /healthz only (not /healthz/ or /healthz/live)
        backend:
          service:
            name: health-svc
            port:
              number: 8080
  - host: web.example.com       # Match requests with Host: web.example.com
    http:
      paths:
      - path: /
        pathType: Prefix        # Catch-all route for this host
        backend:
          service:
            name: frontend
            port:
              number: 80
```

Every path rule requires a `pathType` so matching behavior is predictable:

| `pathType` | Example `path` | Matches | Does not match |
|---|---|---|---|
| `Exact` | `/healthz` | `/healthz` | `/healthz/`, `/healthz/live` |
| `Prefix` | `/v1` | `/v1`, `/v1/`, `/v1/chat` | `/v10`, `/v1beta` |
| `ImplementationSpecific` | Controller-defined | Depends on the Ingress Controller | Depends on the Ingress Controller |


## Ingress: Much more than that

`Ingress` can provide much more than bare routing to internal Services. It can also handle:

- {:.i-scale} Load balancing across backend Pods
- {:.i-shield} TLS termination
- {:.i-plug} Authentication (basic, OAuth, external)
- {:.i-bars} Allow and deny IP lists
- {:.i-route} Service discovery and endpoint updates
{: .icons}

![Diagram of TLS termination and Layer 7 host and path routing to backend Services](images/03-host-path-tls-routing.png)

In practice, TLS termination is one of the coolest features. Instead of managing certificates inside every application container, you store a `kubernetes.io/tls` `Secret` (containing `tls.crt` and `tls.key`) in the same namespace as the `Ingress`. The proxy terminates HTTPS at the edge of the cluster and forwards plain HTTP—or re-encrypted traffic, if needed—to your backend Pods.

## Ingress Controller: the real engine behind Ingress

On its own, an `Ingress` resource is just a set of routing rules, a declarative configuration. If nothing is watching it, running `kubectl apply` will not do anything. 

`Ingress Controller` is the reverse proxy (such as NGINX, Envoy, or a cloud load balancer) that watches those rules and actually handles traffic.
{: .key}

Whenever you create or update a route, it picks up the change and reconfigures the underlying proxy to match.

### The controller reconciliation loop

Under the hood, an Ingress Controller runs a standard Kubernetes control loop:

1. Controller watches the Kubernetes API server for changes to `Ingress`, `IngressClass`, `Service`, `Secret`, and `EndpointSlice` objects.
2. Checks `ingressClassName` to see if the `Ingress` belongs to this controller (so different controllers can coexist).
3. Translates the `Ingress` rules, TLS certificates from `Secret`s, and Pod IPs from `EndpointSlice`s into its proxy configuration (e.g., `nginx.conf`).

```nginx
# 1. WORKER LIST (comes from EndpointSlice Pod IPs)
#    Kubernetes updates these IPs automatically; the controller copies them here.
upstream my_app_pods {
    server 10.244.1.14:8080;   # Pod 1 IP + container port
    server 10.244.2.19:8080;   # Pod 2 IP + container port
}

# 2. HTTP DOOR (comes from Ingress spec.tls / rules)
#    Anyone calling http://app.example.com gets bounced to https://.
server {
    listen 80;
    server_name app.example.com;
    return 308 https://$host$request_uri;
}

# 3. HTTPS DOOR (combines Ingress + Secret + upstream)
server {
    listen 443 ssl;
    server_name app.example.com;

    # TLS CERT & KEY (copied from Secret "app-tls-secret" to disk)
    ssl_certificate     /etc/nginx/secrets/app.crt;
    ssl_certificate_key /etc/nginx/secrets/app.key;

    # PATH RULE (comes from Ingress paths: /api -> api-svc)
    location /api {
        proxy_pass http://my_app_pods;       # Send traffic to the worker list above
        proxy_set_header Host $host;         # Keep the original domain name
    }
}
```

4. It applies the new configuration to the running proxy—often dynamically without dropping active connections.

When an external request arrives, the flow looks like this:

![Step-by-step request flow from external client through LoadBalancer and Ingress Controller to a backend Pod via EndpointSlice](images/02-ingress-packet-flow.png)

One detail that surprises people: even though your `Ingress` YAML points to a `Service`, most Ingress Controllers (including `ingress-nginx`) don't send traffic through the `Service`'s `ClusterIP` and `kube-proxy`. Instead, they read the `EndpointSlice` directly and open connections straight to the backend Pod IPs. That avoids an extra `DNAT` hop and lets the proxy do Layer 7 load balancing, retries, and connection pooling.

## Where Ingress hits its limits

Because the core `Ingress` spec only standardizes basic host matching, path matching, and TLS, any extra behavior—timeouts, body size limits, rate limiting, or header rewrites—ended up in controller-specific `annotations`:

```yaml
metadata:
  annotations:
    nginx.ingress.kubernetes.io/proxy-read-timeout: "300"
    nginx.ingress.kubernetes.io/proxy-body-size: "50m"
```

That works, but those annotations aren't portable if you switch controllers, and mixing infrastructure policy with application routes in one YAML file gets messy in larger teams.

![Comparison of Ingress with controller-specific annotations versus Gateway API role-oriented resources](images/04-ingress-annotations-vs-gateway-api.png)

That's why Kubernetes introduced **Gateway API** (`GatewayClass`, `Gateway`, `HTTPRoute`), which separates cluster infrastructure from application routing and makes features like traffic splitting, header matching, and timeouts first-class fields.

## Wrapping up

`Ingress` sits right on top of the Layer 4 `Service` foundation from [Part 1](/posts/k8s-llm-serving/Kubernetes%20Networking%20101%20%28Part%201%29/). A single `LoadBalancer` or `NodePort` Service brings external traffic to the Ingress Controller Pods; from there, the controller terminates TLS, matches host and path rules, looks up ready Pod IPs via `EndpointSlices`, and proxies the request to your application.
