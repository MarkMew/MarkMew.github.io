---
layout: post
title: "Container on EC2 Can't Get IAM Credentials? Fix the IMDSv2 Hop Limit"
seo_title: "EC2 Container Can't Get IAM Credentials? IMDSv2 Hop Limit"
description: "Diagnose missing instance profile credentials in a container on EC2 by checking IMDSv2 token access, the metadata endpoint, and the response hop limit, and understand the security trade-off of raising the hop limit."
author: Mark_Mew
category: AWS
tags: [AWS, EC2]
keywords: [EC2 container IAM role, IMDSv2 hop limit, HttpPutResponseHopLimit, Docker container no IAM credentials, GitLab Runner IMDSv2, instance profile container, IMDS token request timeout]
date: 2026-3-11
last_modified_at: 2026-12-19
lang: en
---

**The most common reason a container on EC2 cannot get instance profile credentials is an IMDSv2 hop limit of 1.** Traffic from a container through the Docker bridge to the Instance Metadata Service (IMDS) adds one network hop, so the IMDSv2 token response is dropped on the way back and the container only sees `token request timeout` or `no credentials found`. Raising `HttpPutResponseHopLimit` to 2 fixes it, but it also means every container on the host can use the instance's IAM role, so make sure that is what you want before changing it. [AWS IMDS configuration documentation](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-existing-instances.html)

I ran into this while setting up a GitLab CI Runner (Docker executor) on EC2: the AWS CLI worked fine on the host, but the same command inside a pipeline container could not get credentials.

## How EC2 provides IAM role credentials

When a program on EC2 needs to access AWS resources, you can attach a least-privilege IAM role to the instance. EC2 serves temporary credentials through IMDS, and the AWS SDKs and CLI pick them up automatically. [IAM roles for Amazon EC2](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/iam-roles-for-amazon-ec2.html)

IMDS has two versions:

- **IMDSv1**: a plain GET request returns the metadata.
- **IMDSv2**: you first request a session token with PUT, then query metadata with that token.

AWS recommends setting IMDSv2 to Required to prevent application vulnerabilities (such as SSRF) from being used to steal instance credentials. To verify on the host:

```bash
TOKEN=$(curl -fsS -X PUT http://169.254.169.254/latest/api/token \
  -H 'X-aws-ec2-metadata-token-ttl-seconds: 21600')
curl -fsS -H "X-aws-ec2-metadata-token: $TOKEN" \
  http://169.254.169.254/latest/meta-data/iam/security-credentials/
```

If everything works, it returns the IAM role name:

```
<IAM Role Name>
```

> `http://169.254.169.254/latest/meta-data/` also exposes the instance ID, security groups, AMI ID, hostname, region, and more. The AWS SDKs use this endpoint to obtain temporary IAM credentials automatically.
{: .prompt-info}

## Cause 1: the hop limit is too low (most common)

`HttpPutResponseHopLimit` controls how many network hops the IMDSv2 token response can travel. When a container uses the Docker bridge network, the path has an extra layer:

```
container
   ↓
docker bridge (docker0)
   ↓
host network
   ↓
IMDS (169.254.169.254)
```

With a hop limit of 1, the token response never reaches the container and the packet is dropped. The container usually reports:

```
IMDS token request timeout
```

or

```
no credentials found
```

Check the current settings first:

```bash
aws ec2 describe-instances --instance-ids i-xxxx \
  --query "Reservations[].Instances[].MetadataOptions"
```

If `HttpPutResponseHopLimit` is 1, raise it to 2:

```bash
aws ec2 modify-instance-metadata-options \
  --instance-id i-xxxx \
  --http-tokens required \
  --http-put-response-hop-limit 2
```

The change takes effect immediately without a reboot. If the instance was launched from a launch template or an Auto Scaling group, update the launch template's metadata options too, or new instances will come up with the old setting.

Verify from a container on the host:

```bash
docker run --rm curlimages/curl -s -m 3 -X PUT \
  http://169.254.169.254/latest/api/token \
  -H 'X-aws-ec2-metadata-token-ttl-seconds: 60'
```

If it prints a token, the container can now reach IMDSv2.

## Cause 2: the tool only supports IMDSv1

Once IMDSv2 is Required, tools that only speak IMDSv1 send requests without a token and get `401 Unauthorized`. This is common with:

- Old versions of the AWS CLI
- Old versions of the AWS SDKs
- CI images that have not been updated in a long time

The fix is to upgrade the tool, not to set IMDSv2 back to Optional.

## Cause 3: firewall rules block 169.254.169.254

Some hosts and container platforms deliberately block containers from reaching IMDS with iptables. If raising the hop limit did not help, check the host for DROP or REJECT rules targeting `169.254.169.254`:

```bash
sudo iptables -S | grep 169.254.169.254
```

## The security trade-off of raising the hop limit

With a hop limit of 2, **every** container on the host can obtain the instance profile's permissions. On a CI runner, that means anyone who can change a pipeline can act on AWS as that IAM role.

Choose based on your situation:

1. **Set IMDSv2 back to Optional**: not recommended; it gives up the protection IMDSv2 provides.
2. **Raise the hop limit to 2**: reasonable when the runner only executes trusted projects and the instance profile is already scoped to the minimum.
3. **Use short-lived credentials per workload**: when different projects need different permissions, use GitLab OIDC with `AssumeRoleWithWebIdentity`, or on EKS use [IRSA](/en/posts/aws-eks-irsa-service-account-iam-role/) / [Pod Identity](/en/posts/eks-irsa-to-pod-identity-migration/). Do not put long-lived IAM user access keys in runner environment variables as a workaround.

> On EKS, AWS recommends keeping the worker node hop limit at 1 to deliberately stop Pods from using the node's IAM role. Pods should get their permissions from IRSA or Pod Identity instead.
{: .prompt-warning}

## Conclusion

- If a container on EC2 cannot get IAM role credentials, check `HttpPutResponseHopLimit` first. The Docker bridge network needs 2.
- A `401 Unauthorized` means the tool only supports IMDSv1. Upgrade the tool instead of turning off IMDSv2.
- Raising the hop limit lets every container on the host share the instance profile's permissions. Evaluate this carefully on shared hosts such as CI runners.
- For instances launched from a launch template, update the template's metadata options as well.

## References

1. [IAM roles for Amazon EC2](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/iam-roles-for-amazon-ec2.html)
2. [Modify instance metadata options for existing instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-existing-instances.html)
3. [Configure instance metadata options for new instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-new-instances.html)
