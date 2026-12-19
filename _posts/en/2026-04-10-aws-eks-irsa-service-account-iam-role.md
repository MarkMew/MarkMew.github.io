---
layout: post
title: "AWS EKS IRSA Tutorial: How Pods Assume IAM Roles via Service Accounts"
seo_title: "AWS EKS IRSA: How Pods Assume IAM Roles via Service Accounts"
description: "Configure IRSA on AWS EKS so Pods assume IAM Roles via Service Accounts and access S3 and Secrets Manager without long-lived credentials, including how to check the OIDC provider and verify the result."
author: Mark_Mew
categories: [K8S]
tags: [EKS, K8S, IAM]
keywords: [AWS EKS IRSA, EKS IRSA guide, EKS Service Account IAM Role, EKS Pod AWS permissions, EKS Pod access S3, EKS Secrets Manager, IAM Roles for Service Accounts, Kubernetes Service Account IAM Role]
date: 2026-4-10
last_modified_at: 2026-12-19
lang: en
---

**To give Pods in EKS secure access to AWS, you do not need IAM user access keys: use IRSA (IAM Roles for Service Accounts) to map a Kubernetes service account to an IAM role.** It takes three steps: make sure the cluster has an IAM OIDC provider, create an IAM role that trusts the service account, and add the `eks.amazonaws.com/role-arn` annotation to the service account. Once the Pod starts, the AWS SDK automatically exchanges the service account token for temporary credentials from STS. [AWS IRSA documentation](https://docs.aws.amazon.com/eks/latest/userguide/iam-roles-for-service-accounts.html)

This post uses a database backup CronJob as the example: the Pod reads database credentials from Secrets Manager and uploads the backup file to S3. If your cluster is newer and you want to avoid per-cluster OIDC setup, also see [IRSA vs. Pod Identity and how to migrate](/en/posts/eks-irsa-to-pod-identity-migration/).

## Why not use IAM user access keys

Scheduling a CronJob to back up a database is a perfectly normal requirement. Database credentials can live in Secrets Manager with rotation, but if uploading to S3 also requires a static IAM user access key, you now have one more long-lived credential to store, rotate, and investigate if it leaks.

With IRSA, the Pod obtains temporary permissions only at runtime. Credentials expire and refresh automatically, the application stores no keys, and the permissions are bound to one specific service account in one specific namespace, so other Pods cannot use them.

## Example scenario: a backup CronJob

The following manifests include a Namespace, a SecretProviderClass that mounts Secrets Manager through the Secrets Store CSI Driver, a ServiceAccount with the IRSA annotation, and the CronJob:

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: database-backup

---
apiVersion: secrets-store.csi.x-k8s.io/v1
kind: SecretProviderClass
metadata:
  namespace: database-backup
  name: example
spec:
  provider: aws
  secretObjects:
    - secretName: example-db-secret
      type: Opaque
      data:
        - key: db-user
          objectName: db-user
        - key: db-password
          objectName: db-password
        - key: db-host
          objectName: db-host
        - key: db-port
          objectName: db-port
  parameters:
    objects:  |
      - objectName: "<database_arn>"
        objectType: secretsmanager
        jmesPath:
          - path: username
            objectAlias: db-user
          - path: password
            objectAlias: db-password
          - path: host
            objectAlias: db-host
          - path: "port | to_string(@)"
            objectAlias: db-port
---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: database-backup-sa
  namespace: database-backup
  annotations:
    eks.amazonaws.com/role-arn: <iam_role_arn>
---
apiVersion: batch/v1
kind: CronJob
metadata:
  name: bpm-backup
  namespace: database-backup
spec:
  schedule: "13 */2 * * *"
  jobTemplate:
    spec:
      template:
        spec:
          serviceAccountName: database-backup-sa
          containers:
            - name: example-backup
              image: postgres:17-alpine
              imagePullPolicy: IfNotPresent
              command:
              - /bin/sh
              - -c
              - |
                export HOST=$(cat /mnt/secrets-store/db-host)
                export PORT=$(cat /mnt/secrets-store/db-port)
                export USERNAME=$(cat /mnt/secrets-store/db-user)
                export PASSWORD=$(cat /mnt/secrets-store/db-password)
                DATABASE="example-backup"
                apk add --no-cache aws-cli
                BACKUP_FILE="/tmp/example_backup_$(date +%Y%m%d_%H%M%S).sql"
                PGPASSWORD=$PASSWORD pg_dump -h $HOST -p $PORT -U $USERNAME -d $DATABASE -f $BACKUP_FILE
                aws s3 cp $BACKUP_FILE s3://<bucket_name>/example-backup/
              resources:
                limits:
                  cpu: "100m"
                  memory: "512Mi"
                requests:
                  cpu: "50m"
                  memory: "64Mi"
              volumeMounts:
              - name: secrets-store
                mountPath: /mnt/secrets-store
                readOnly: true
          volumes:
          - name: secrets-store
            csi:
              driver: secrets-store.csi.k8s.io
              readOnly: true
              volumeAttributes:
                secretProviderClass: example
          restartPolicy: OnFailure
```

The AWS provider for the Secrets Store CSI Driver also reads Secrets Manager using the Pod's service account identity, so reading secrets and uploading to S3 use the same IAM role.

> `secretObjects` in a SecretProviderClass only creates a Kubernetes Secret when the CSI Driver has `syncSecret.enabled` turned on. Otherwise you will see "Secret not found" errors. See [EKS Secrets Store CSI sync issue](/en/posts/eks-secrets-store-csi-sync-secret/).
{: .prompt-info}

## Step 1: Make sure the cluster has an IAM OIDC provider

IRSA relies on the cluster's IAM OIDC identity provider so that AWS IAM trusts the service account tokens EKS issues. Clusters created with `eksctl` or common Terraform modules usually get one automatically, but clusters created from the Console may not. Check first:

```bash
# Get the cluster's OIDC issuer
aws eks describe-cluster --name <cluster_name> \
  --query "cluster.identity.oidc.issuer" --output text

# Check whether IAM already has a matching provider (compare the ID at the end of the issuer)
aws iam list-open-id-connect-providers
```

If it is missing, create it with `eksctl`:

```bash
eksctl utils associate-iam-oidc-provider --cluster <cluster_name> --approve
```

## Step 2: Create the IAM role and permissions policy

Create an IAM role, note its ARN, and put it in the ServiceAccount annotation above:

`eks.amazonaws.com/role-arn: <iam_role_arn>`

Then attach a policy that allows reading from Secrets Manager and uploading to S3. If the secret is encrypted with a customer managed KMS key, add the KMS permissions as well:

```json
{
    "Statement": [
        {
            "Action": [
                "kms:Decrypt",
                "kms:Encrypt"
            ],
            "Effect": "Allow",
            "Resource": [
                "<kms_key_arn>"
            ]
        },
        {
            "Action": [
                "secretsmanager:GetResourcePolicy",
                "secretsmanager:GetSecretValue",
                "secretsmanager:DescribeSecret",
                "secretsmanager:ListSecretVersionIds"
            ],
            "Effect": "Allow",
            "Resource": [
                "<secrets_manager_arn>"
            ]
        },
        {
            "Action": [
                "secretsmanager:ListSecrets"
            ],
            "Effect": "Allow",
            "Resource": "*"
        },
        {
            "Action": [
                "s3:PutObject",
                "s3:PutObjectAcl"
            ],
            "Effect": "Allow",
            "Resource": "arn:aws:s3:::<bucket_name>/*"
        }
    ],
    "Version": "2012-10-17"
}
```

> This policy is on the permissive side. For reading secrets, `secretsmanager:GetSecretValue`, `secretsmanager:DescribeSecret`, and `kms:Decrypt` are usually enough, and if the bucket has ACLs disabled (the S3 default), `s3:PutObjectAcl` is unnecessary. Tighten it further for production.
{: .prompt-tip}

## Step 3: Configure the trust relationship

What actually makes IRSA work is the IAM role's trust relationship. It tells IAM that only tokens from this cluster's OIDC provider, for the specified service account, can assume the role.

```json
{
    "Version": "2012-10-17",
    "Statement": [
        {
            "Effect": "Allow",
            "Principal": {
                "Federated": "arn:aws:iam::<aws_account_id>:oidc-provider/oidc.eks.ap-northeast-1.amazonaws.com/id/<identity_provider_id>"
            },
            "Action": "sts:AssumeRoleWithWebIdentity",
            "Condition": {
                "StringEquals": {
                    "oidc.eks.ap-northeast-1.amazonaws.com/id/<identity_provider_id>:sub": "system:serviceaccount:database-backup:database-backup-sa",
                    "oidc.eks.ap-northeast-1.amazonaws.com/id/<identity_provider_id>:aud": "sts.amazonaws.com"
                }
            }
        }
    ]
}
```

The two conditions that matter:

1. `sub` must exactly match `system:serviceaccount:<namespace>:<service_account>`
2. `aud` must be `sts.amazonaws.com`

When both conditions match, the Pod can use that service account's identity to obtain temporary credentials from AWS STS through OIDC.

## Step 4: Verify the identity the Pod receives

The annotation only applies to Pods created **after** it is added. If you add it to an existing Deployment, recreate the Pods for it to take effect; a CronJob picks it up on its next scheduled run.

Confirm the IRSA environment variables were injected into the Pod:

```bash
kubectl exec -n database-backup <pod_name> -- env | grep AWS_
```

You should see `AWS_ROLE_ARN` and `AWS_WEB_IDENTITY_TOKEN_FILE`. Then check the identity actually in use:

```bash
kubectl exec -n database-backup <pod_name> -- aws sts get-caller-identity
```

If the returned `Arn` is `assumed-role/<role_name>/...`, IRSA is working.

## Conclusion

- When Pods on EKS need AWS permissions, use IRSA instead of IAM user access keys. Credentials rotate automatically and never have to be stored in the application.
- Setup order: confirm the OIDC provider → create the IAM role and permissions → configure the trust relationship → annotate the ServiceAccount.
- The `sub` condition in the trust relationship decides which service account in which namespace can use the role, so keep it precise.
- Verify with `env | grep AWS_` and `aws sts get-caller-identity`, and remember to recreate Pods after adding the annotation.

## Common questions

### The Pod reports `Not authorized to perform sts:AssumeRoleWithWebIdentity`. Why?

Usually the trust relationship conditions do not match. Check that the namespace and service account name in `sub` match what the Pod actually uses, and that the OIDC provider ID belongs to this cluster.

### Why is there no `AWS_ROLE_ARN` environment variable in the Pod?

EKS did not inject the IRSA settings into this Pod. Make sure the Pod's `serviceAccountName` points to the annotated service account, and recreate the Pod after adding the annotation.

### Should I use IRSA or EKS Pod Identity?

Both let Pods use IAM role permissions. IRSA has the broadest compatibility; Pod Identity removes the need to set up an OIDC provider and trust policy for every cluster, so management is more centralized. For a comparison and migration steps, see [How to migrate EKS IRSA to Pod Identity](/en/posts/eks-irsa-to-pod-identity-migration/).

## References

- [IAM roles for service accounts](https://docs.aws.amazon.com/eks/latest/userguide/iam-roles-for-service-accounts.html)
- [Create an IAM OIDC provider for your cluster](https://docs.aws.amazon.com/eks/latest/userguide/enable-iam-roles-for-service-accounts.html)
- [Assign IAM roles to Kubernetes service accounts](https://docs.aws.amazon.com/eks/latest/userguide/associate-service-account-role.html)
