---
layout: post
title: "AWS EKS RBAC Guide: Add a Namespace Admin User"
description: "Add a namespace admin user in AWS EKS with IAM policies, EKS Access Entries, Roles, RoleBindings, and ClusterRoles, and compare it with the EKS access policy approach."
author: Mark_Mew
date: 2026-03-31
last_modified_at: 2026-12-19
categories: [K8S]
tags: [EKS, K8S, RBAC, IAM]
keywords: [AWS EKS RBAC, EKS namespace admin, Kubernetes RBAC, EKS Access Entry, EKS access policy, AmazonEKSAdminPolicy, IAM User, RoleBinding, ClusterRoleBinding]
lang: en
---

**To let an IAM user manage only one namespace in EKS, you need three things: an EKS Access Entry that maps the IAM identity to a Kubernetes user or group, a Role and RoleBinding in that namespace that grant full access, and a ClusterRole that adds read-only cluster-level permissions such as listing nodes and namespaces.** A Role alone is not enough, because many `kubectl` operations query cluster-scoped resources. [Amazon EKS access entries documentation](https://docs.aws.amazon.com/eks/latest/userguide/access-entries.html)

If you do not need fine-grained custom permissions, you can instead associate the AWS-managed `AmazonEKSAdminPolicy` with the access entry at namespace scope and skip writing RBAC YAML entirely. See [the alternative at the end of this post](#alternative-use-an-eks-access-policy).

This post uses the `demo` namespace as an example and walks through the full setup from IAM to RBAC.

---

## Overview

1. Create an IAM User and attach a minimal permission Policy
2. Create an EKS Access Entry to map the IAM User to a K8S identity
3. Create a Namespace Role and RoleBinding
4. Create a ClusterRole and ClusterRoleBinding (minimum cluster-level permissions)
5. Configure kubeconfig and verify

---

## Step 1: Create an IAM Policy

Create an IAM Policy that allows the user to call `eks:DescribeCluster`. This is the minimum permission required to run `aws eks update-kubeconfig`:

```json
{
    "Statement": [
        {
            "Action": "eks:DescribeCluster",
            "Effect": "Allow",
            "Resource": [
                "arn:aws:eks:ap-northeast-1:{AWS_ACCOUNT_ID}:cluster/{AWS_EKS_CLUSTER_NAME}"
            ]
        }
    ],
    "Version": "2012-10-17"
}
```

After creating the IAM User, attach this Policy to it.

---

## Step 2: Create an EKS Access Entry

AWS EKS currently supports two ways to map IAM identities to K8S RBAC:

- **EKS Access Entry** (new approach, recommended)
- **aws-auth ConfigMap** (legacy approach, still supported)

### Option 1: Using EKS Access Entry (Recommended)

Access entries require the cluster authentication mode to be `API` or `API_AND_CONFIG_MAP`. If the cluster is still in the legacy `CONFIG_MAP` mode, switch it first:

```bash
aws eks update-cluster-config \
  --name {AWS_EKS_CLUSTER_NAME} \
  --access-config authenticationMode=API_AND_CONFIG_MAP
```

Then create the access entry:

```bash
aws eks create-access-entry \
  --cluster-name {AWS_EKS_CLUSTER_NAME} \
  --principal-arn arn:aws:iam::{AWS_ACCOUNT_ID}:user/demo-admin \
  --username demo-admin \
  --kubernetes-groups demo-admin
```

### Option 2: Editing the aws-auth ConfigMap (Legacy)

```bash
kubectl edit configmap aws-auth -n kube-system
```

Add the following under `mapUsers`:

```yaml
mapUsers: |
  - userarn: arn:aws:iam::{AWS_ACCOUNT_ID}:user/demo-admin
    username: demo-admin
    groups:
      - demo-admin
```

---

## Step 3: Create a Namespace Role and RoleBinding

Create a `Role` in the `demo` namespace granting full access to common resources, then bind it to the `demo-admin` group via a `RoleBinding`:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: demo-admin
  namespace: demo
rules:
  - apiGroups: ["*"]
    resources: ["pods", "pods/log", "pods/exec", "pods/portforward", "secrets", "ingresses", "ingresses/status", "services", "configmaps", "deployments", "replicasets", "statefulsets", "jobs", "cronjobs"]
    verbs: ["get", "list", "watch", "create", "patch", "update", "delete"]
  - apiGroups: ["*"]
    resources: ["serviceaccounts", "roles", "rolebindings"]
    verbs: ["get", "list", "watch", "create", "patch", "update", "delete"]

---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: demo-admin
  namespace: demo
roleRef:
  kind: Role
  name: demo-admin
  apiGroup: rbac.authorization.k8s.io
subjects:
- kind: Group
  name: demo-admin
  apiGroup: rbac.authorization.k8s.io
```

```bash
kubectl apply -f role.yaml
```

---

## Step 4: Create a ClusterRole and ClusterRoleBinding

A Namespace-scoped Role alone is not enough. Many `kubectl` operations (e.g., listing nodes, listing namespaces) require minimum cluster-level permissions.

Create a `ClusterRole` that grants read-only access to cluster resources:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: list-node-role
rules:
  - apiGroups: [""]
    resources: ["nodes", "persistentvolumes"]
    verbs: ["get", "watch", "list"]
  - apiGroups: [""]
    resources: ["namespaces"]
    verbs: ["get", "list"]
  - apiGroups: ["storage.k8s.io"]
    resources: ["storageclasses"]
    verbs: ["list", "watch"]

---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: list-node-role-binding
subjects:
- kind: User
  name: demo-admin
  apiGroup: rbac.authorization.k8s.io
roleRef:
  kind: ClusterRole
  name: list-node-role
  apiGroup: rbac.authorization.k8s.io
```

```bash
kubectl apply -f cluster-role.yaml
```

---

## Step 5: Configure kubeconfig for the User

Have the target user run the following command on their machine to obtain cluster access credentials:

```bash
aws eks update-kubeconfig \
  --region ap-northeast-1 \
  --name {AWS_EKS_CLUSTER_NAME}
```

---

## Verification

Confirm the current user's K8S identity mapping:

```bash
kubectl auth whoami
```

Verify access to resources in the `demo` namespace:

```bash
kubectl get pods -n demo
```

Confirm that access to other namespaces is denied (should receive `Forbidden`):

```bash
kubectl get pods -n default
```

List every permission the user has in the `demo` namespace:

```bash
kubectl auth can-i --list -n demo
```

---

## Alternative: use an EKS access policy

If all you need is "admin of this namespace" and you do not want to pick resources one by one, associate an AWS-managed access policy with the access entry at namespace scope. This replaces steps 3 and 4. [EKS access policies documentation](https://docs.aws.amazon.com/eks/latest/userguide/access-policies.html)

```bash
aws eks associate-access-policy \
  --cluster-name {AWS_EKS_CLUSTER_NAME} \
  --principal-arn arn:aws:iam::{AWS_ACCOUNT_ID}:user/demo-admin \
  --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSAdminPolicy \
  --access-scope type=namespace,namespaces=demo
```

| | Custom Role / ClusterRole | EKS access policy |
|---|---|---|
| Permission granularity | Pick exact resources and verbs | Uses permissions predefined by AWS |
| Where it is managed | Kubernetes RBAC YAML | EKS API (Console, CLI, Terraform) |
| Best for | Custom permissions, or RBAC already managed through GitOps | Granting access quickly and managing it centrally on the AWS side |

---

## Conclusion

- To let an IAM user manage a specific namespace, you need an Access Entry (identity mapping), a Role and RoleBinding (namespace permissions), and a ClusterRole (read-only cluster-level permissions).
- Prefer Access Entries on new clusters. Use the `aws-auth` ConfigMap only for backward compatibility on older clusters.
- If you do not need custom permissions, `AmazonEKSAdminPolicy` with namespace scope is the simplest option.
- After setup, verify the permission boundary with `kubectl auth whoami`, `kubectl auth can-i --list`, and a `Forbidden` response from another namespace.

## Common questions

### I created a Role and RoleBinding, so why do some kubectl commands still fail?

A Role can only grant access to resources inside a namespace. Commands such as `kubectl get nodes` and `kubectl get namespaces` query cluster-scoped resources, which must be granted through a ClusterRole and ClusterRoleBinding.

### kubectl returns `You must be logged in to the server (Unauthorized)`. Why?

EKS does not recognize the IAM identity. Check that the access entry's `principal-arn` exactly matches the ARN shown by `aws sts get-caller-identity`, and that the cluster authentication mode allows access entries.

### Can this user grant themselves more permissions?

No. Although the Role allows creating `roles` and `rolebindings`, Kubernetes RBAC prevents users from granting permissions they do not already hold, so the user can only hand out permissions they already have within the `demo` namespace. [Kubernetes RBAC privilege escalation prevention](https://kubernetes.io/docs/reference/access-authn-authz/rbac/#privilege-escalation-prevention-and-bootstrapping)

## References

- [Grant IAM users access to Kubernetes with EKS access entries](https://docs.aws.amazon.com/eks/latest/userguide/access-entries.html)
- [Associate access policies with access entries](https://docs.aws.amazon.com/eks/latest/userguide/access-policies.html)
- [Kubernetes RBAC Authorization](https://kubernetes.io/docs/reference/access-authn-authz/rbac/)
