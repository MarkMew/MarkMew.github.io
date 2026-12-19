---
layout: post
title: "EC2 上的 Container 拿不到 IAM Role 權限？IMDSv2 hop limit 排查與設定"
description: "EC2 上的容器無法取得執行個體設定檔憑證時，檢查 IMDSv2 Token 請求、Metadata 端點與回應的 hop limit，並說明調高 hop limit 的安全取捨。"
author: Mark_Mew
category: AWS
tags: [AWS, EC2]
keywords: [EC2 Container IAM Role, IMDSv2 hop limit, HttpPutResponseHopLimit, Docker 取不到 IAM 權限, GitLab Runner IMDSv2, Instance Profile Container, IMDS token request timeout]
lang: zh-TW
date: 2026-3-11
last_modified_at: 2026-12-19
---

**EC2 上的 Container 拿不到 Instance Profile 權限，最常見的原因是 IMDSv2 的 hop limit 設成 1。** Container 經過 Docker bridge 連到 Instance Metadata Service（IMDS）會多一個網路 hop，IMDSv2 的 token 回應因此在半路被丟掉，Container 只看到 `token request timeout` 或 `no credentials found`。把 `HttpPutResponseHopLimit` 調成 2 就能解決，但這也代表主機上所有 Container 都能使用這台 EC2 的 IAM Role，調整前要確認這是你要的結果。[AWS IMDS 設定文件](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-existing-instances.html)

我是在 EC2 上架設 GitLab CI Runner（Docker executor）時遇到這個問題：直接在主機上執行 AWS CLI 正常，同樣的指令放進 Pipeline 的 Container 裡就拿不到權限。

## EC2 怎麼提供 IAM Role 憑證

在 EC2 上執行需要存取 AWS 資源的程式時，可以為執行個體指派具備最小權限的 IAM Role。EC2 透過 IMDS 提供暫時憑證，AWS SDK 和 CLI 會自動向它取得。[IAM roles for Amazon EC2](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/iam-roles-for-amazon-ec2.html)

IMDS 有兩個版本：

- **IMDSv1**：直接送 GET 請求就能拿到 Metadata。
- **IMDSv2**：先用 PUT 取得 session token，再帶著 token 查詢 Metadata。

AWS 建議把 IMDSv2 設為 Required，防止應用程式漏洞（例如 SSRF）被利用來偷取執行個體的憑證。在主機上驗證的方式如下：

```bash
TOKEN=$(curl -fsS -X PUT http://169.254.169.254/latest/api/token \
  -H 'X-aws-ec2-metadata-token-ttl-seconds: 21600')
curl -fsS -H "X-aws-ec2-metadata-token: $TOKEN" \
  http://169.254.169.254/latest/meta-data/iam/security-credentials/
```

順利的話會回傳 IAM Role 名稱：

```
<IAM Role Name>
```

> 透過 `http://169.254.169.254/latest/meta-data/` 還能取得 instance ID、Security Group、AMI ID、hostname、region 等資訊。AWS SDK 就是用這個端點自動取得 IAM 暫時憑證。
{: .prompt-info}

## 原因一：hop limit 太小（最常見）

`HttpPutResponseHopLimit` 決定 IMDSv2 的 token 回應可以經過幾個網路 hop。Container 使用 Docker bridge 網路時，路徑會多一層：

```
container
   ↓
docker bridge (docker0)
   ↓
host network
   ↓
IMDS (169.254.169.254)
```

hop limit 為 1 時，token 回應到不了 Container，封包被丟掉，Container 看到的通常是：

```
IMDS token request timeout
```

或

```
no credentials found
```

先查看目前的設定：

```bash
aws ec2 describe-instances --instance-ids i-xxxx \
  --query "Reservations[].Instances[].MetadataOptions"
```

確認 `HttpPutResponseHopLimit` 是 1 後，調成 2：

```bash
aws ec2 modify-instance-metadata-options \
  --instance-id i-xxxx \
  --http-tokens required \
  --http-put-response-hop-limit 2
```

這個修改立即生效，不需要重新開機。若機器由 Launch Template 或 Auto Scaling Group 建立，也要同步修改 Launch Template 的 Metadata options，否則新機器會回到舊設定。

在主機上用 Container 驗證：

```bash
docker run --rm curlimages/curl -s -m 3 -X PUT \
  http://169.254.169.254/latest/api/token \
  -H 'X-aws-ec2-metadata-token-ttl-seconds: 60'
```

有回傳一串 token 就代表 Container 已經能連到 IMDSv2。

## 原因二：工具只支援 IMDSv1

IMDSv2 設為 Required 後，只會 IMDSv1 的工具送出的請求沒有 token，會收到 `401 Unauthorized`。常見於：

- 舊版 AWS CLI
- 舊版 AWS SDK
- 很久沒更新的 CI Image

解法是升級工具版本，而不是把 IMDSv2 改回 Optional。

## 原因三：防火牆規則擋住 169.254.169.254

部分主機或 Container 平台會用 iptables 刻意阻擋 Container 存取 IMDS。若 hop limit 已調整仍然連不到，檢查主機上是否有針對 `169.254.169.254` 的 DROP 或 REJECT 規則：

```bash
sudo iptables -S | grep 169.254.169.254
```

## 調高 hop limit 前的安全取捨

hop limit 調成 2 之後，主機上**每一個** Container 都能拿到 Instance Profile 的權限。對 CI Runner 來說，這代表任何能修改 Pipeline 的人都能以這個 IAM Role 操作 AWS。

可以依情況選擇：

1. **IMDSv2 改回 Optional**：不建議，等於放棄 IMDSv2 的防護。
2. **hop limit 調成 2**：適合 Runner 只執行受信任專案，且 Instance Profile 權限已縮到最小的情況。
3. **改用工作負載專屬的短期憑證**：不同專案需要不同權限時，改用 GitLab 的 OIDC 搭配 `AssumeRoleWithWebIdentity`，或在 EKS 上使用 [IRSA](/posts/aws-eks-irsa-service-account-iam-role/) / [Pod Identity](/posts/eks-irsa-to-pod-identity-migration/)。不要把長期 IAM User Access Key 放進 Runner 的環境變數當替代方案。

> 在 EKS 上，AWS 建議 Worker Node 維持 hop limit 1，刻意阻止 Pod 取得節點的 IAM Role，Pod 的權限改由 IRSA 或 Pod Identity 提供。
{: .prompt-warning}

## 結論

- EC2 上的 Container 拿不到 IAM Role 權限，先檢查 `HttpPutResponseHopLimit`。Docker bridge 網路需要 2。
- 若是 `401 Unauthorized`，代表工具只支援 IMDSv1，應升級工具，不要關掉 IMDSv2。
- 調高 hop limit 會讓主機上所有 Container 共用 Instance Profile 權限，CI Runner 這類多人共用的主機要特別評估。
- 用 Launch Template 建立的機器，記得一起修改 Launch Template 的 Metadata options。

## 參考資料

1. [IAM roles for Amazon EC2](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/iam-roles-for-amazon-ec2.html)
2. [Modify instance metadata options for existing instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-existing-instances.html)
3. [Configure instance metadata options for new instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-new-instances.html)
