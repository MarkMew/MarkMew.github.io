---
layout: post
title: "Why an EC2 Container Cannot Reach Instance Profile Credentials with IMDSv2"
seo_title: "Why EC2 Containers Can't Get IAM Credentials with IMDSv2"

description: "Diagnose missing instance profile credentials in a container on EC2 by checking IMDSv2 token access and the metadata response hop limit."
author: Mark_Mew
category: AWS
tags: [AWS, EC2]
date: 2026-3-11
last_modified_at: 2026-11-05
lang: en
---

When you need to access AWS resources from workloads running on EC2,

we all know the best practice is to attach an IAM Instance Profile Role with least privilege.

EC2 exposes temporary instance profile credentials through the Instance Metadata Service (IMDS). When IMDSv2 is required, first request a token and then use it for the metadata request:

```bash
TOKEN=$(curl -fsS -X PUT http://169.254.169.254/latest/api/token \
  -H 'X-aws-ec2-metadata-token-ttl-seconds: 21600')
curl -fsS -H "X-aws-ec2-metadata-token: $TOKEN" \
  http://169.254.169.254/latest/meta-data/iam/security-credentials/
```

If everything works correctly, you should see:

```
<IAM Profile Name>
```

However, after requiring IMDSv2,

a container running inside EC2 may fail to obtain credentials.

EC2 instance detail page -> `Actions` -> `Instance settings` -> `Modify instance metadata options`

Traditionally, IMDSv2 was often set to Optional,

but AWS later recommended setting it to Required.

This is to reduce the risk of abused applications or vulnerabilities

stealing instance credentials or metadata.

> Inside an EC2 instance, a local URL provides a lot of information, for example:
> ```
> http://169.254.169.254/latest/meta-data/
> ```
> You can get data such as:
> * instance ID
> * IAM role credentials
> * security groups
> * AMI ID
> * hostname
> * region
> Many applications (such as AWS SDKs) use this data to automatically obtain temporary IAM credentials.
{: .prompt-info}

In early IMDSv1, you could get metadata with a simple request.

IMDSv2 adds a session token mechanism:

first get a token, then request metadata.

But if AWS recommends setting IMDSv2 to required,

does that mean changing back to optional is not the right fix?

Exactly. When running Docker on EC2, there are other possible causes as well.

1. IMDSv2 requires a token, but your tooling only supports IMDSv1

   IMDSv2 flow:
   1) Send PUT to obtain a token
   2) Use the token to GET metadata
   Some older tools (or older SDK versions) only support IMDSv1, for example:
   - older AWS CLI versions
   - older SDK versions
   - some CI images
   The result becomes `401 Unauthorized` because no token is provided.

2. Hop limit issue

    EC2 metadata options include:
    ```
    HttpPutResponseHopLimit
    ```
    The default is usually:
    ```
    1
    ```

    But from a Docker container to metadata, there is usually one extra network hop:
    ```
    container
        -> docker bridge
        -> EC2 instance network
        -> 169.254.169.254
    ```

    So when hop=1, the token response cannot return to the container.

    This leads to errors like:
    ```
    IMDSv2 token request timeout
    ```

    This is one of the most common causes in CI runners.

    The fix is to increase the hop limit.

    For example:
    ```bash
    aws ec2 modify-instance-metadata-options \
        --instance-id i-xxxx \
        --http-put-response-hop-limit 2
    ```

3. Docker network policy / iptables

    If the IMDSv2 token request still fails after checking the hop limit, inspect container networking and any firewall rules that might block `169.254.169.254`.

---

I encountered this issue

while setting up a GitLab CI Runner on EC2.

In the pipeline, container network flow looked like this:

```
container -> docker bridge (docker0) -> host network -> IMDS
```

When the token response came back:

```
IMDS -> host network -> docker bridge -> container
```

The actual hop count could become:
```
2 hops
```

If:
```
HttpPutResponseHopLimit = 1
```

the packet is dropped.

So containers usually end up seeing:

```
IMDS token request timeout
```

or

```
no credentials found
```

There is more than one possible solution:

1. Keep IMDSv2 required. If containers need instance metadata, set the metadata response hop limit to `2`, then test the token request from inside the container. AWS recommends this setting for container environments.
2. Check that the container can reach `169.254.169.254` and that its AWS SDK supports IMDSv2. If the token request succeeds but credentials still fail, inspect the instance profile and IAM permissions separately.
3. For workloads that should not share the host instance profile, use a workload-specific role or another short-lived credential mechanism appropriate to the platform. Do not put long-lived IAM user access keys in the runner environment as a workaround.


References
---
1. [IAM roles for Amazon EC2](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/iam-roles-for-amazon-ec2.html)

2. [Configure instance metadata options for new instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-new-instances.html)
