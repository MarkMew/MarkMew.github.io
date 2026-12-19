---
layout: post
title: "EC2 上のコンテナが IAM ロールの権限を取得できない？IMDSv2 のホップ制限の確認と設定"
description: "EC2 上のコンテナでインスタンスプロファイルの認証情報を取得できない場合に、IMDSv2 のトークン取得、メタデータエンドポイント、応答のホップ制限を確認し、ホップ制限を引き上げる際のセキュリティ上のトレードオフも解説します。"
author: Mark_Mew
category: AWS
tags: [AWS, EC2]
keywords: [EC2 コンテナ IAM ロール, IMDSv2 hop limit, HttpPutResponseHopLimit, Docker IAM 権限 取得できない, GitLab Runner IMDSv2, Instance Profile コンテナ, IMDS token request timeout]
lang: ja
date: 2026-3-11
last_modified_at: 2026-12-19
---

**EC2 上のコンテナがインスタンスプロファイルの権限を取得できない場合、最もよくある原因は IMDSv2 のホップ制限が 1 になっていることです。** コンテナが Docker bridge を経由して Instance Metadata Service（IMDS）に接続すると、ネットワークのホップが 1 つ増えます。そのため IMDSv2 のトークン応答が途中で破棄され、コンテナには `token request timeout` や `no credentials found` しか見えません。`HttpPutResponseHopLimit` を 2 にすれば解決しますが、これはホスト上のすべてのコンテナがこの EC2 の IAM ロールを使えるようになることも意味します。変更する前に、それが意図した状態かを確認してください。[AWS IMDS 設定ドキュメント](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-existing-instances.html)

私がこの問題に遭遇したのは、EC2 上に GitLab CI Runner（Docker executor）を構築したときでした。ホスト上で直接 AWS CLI を実行すると問題ないのに、同じコマンドを Pipeline のコンテナ内で実行すると権限を取得できませんでした。

## EC2 が IAM ロールの認証情報を提供する仕組み

EC2 上で AWS リソースにアクセスするプログラムを実行する場合、最小権限の IAM ロールをインスタンスに割り当てられます。EC2 は IMDS を通じて一時的な認証情報を提供し、AWS SDK や CLI は自動的にそこから取得します。[IAM roles for Amazon EC2](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/iam-roles-for-amazon-ec2.html)

IMDS には 2 つのバージョンがあります。

- **IMDSv1**：GET リクエストを送るだけでメタデータを取得できます。
- **IMDSv2**：まず PUT でセッショントークンを取得し、そのトークンを付けてメタデータを問い合わせます。

AWS は IMDSv2 を Required に設定することを推奨しています。アプリケーションの脆弱性（SSRF など）を悪用してインスタンスの認証情報を盗まれるのを防ぐためです。ホスト上では次のように確認できます。

```bash
TOKEN=$(curl -fsS -X PUT http://169.254.169.254/latest/api/token \
  -H 'X-aws-ec2-metadata-token-ttl-seconds: 21600')
curl -fsS -H "X-aws-ec2-metadata-token: $TOKEN" \
  http://169.254.169.254/latest/meta-data/iam/security-credentials/
```

うまくいけば IAM ロール名が返ってきます。

```
<IAM Role Name>
```

> `http://169.254.169.254/latest/meta-data/` からは instance ID、Security Group、AMI ID、hostname、region などの情報も取得できます。AWS SDK はこのエンドポイントを使って IAM の一時的な認証情報を自動取得しています。
{: .prompt-info}

## 原因 1：ホップ制限が小さすぎる（最も多い）

`HttpPutResponseHopLimit` は、IMDSv2 のトークン応答が通過できるネットワークホップ数を決めます。コンテナが Docker bridge ネットワークを使う場合、経路が 1 段増えます。

```
container
   ↓
docker bridge (docker0)
   ↓
host network
   ↓
IMDS (169.254.169.254)
```

ホップ制限が 1 だとトークン応答がコンテナまで届かずパケットが破棄され、コンテナ側では通常次のように表示されます。

```
IMDS token request timeout
```

または

```
no credentials found
```

まず現在の設定を確認します。

```bash
aws ec2 describe-instances --instance-ids i-xxxx \
  --query "Reservations[].Instances[].MetadataOptions"
```

`HttpPutResponseHopLimit` が 1 であることを確認したら、2 に変更します。

```bash
aws ec2 modify-instance-metadata-options \
  --instance-id i-xxxx \
  --http-tokens required \
  --http-put-response-hop-limit 2
```

この変更はすぐに反映され、再起動は不要です。インスタンスを Launch Template や Auto Scaling Group で作成している場合は、Launch Template の Metadata options も合わせて変更してください。そうしないと新しいインスタンスは元の設定に戻ります。

ホスト上でコンテナを使って確認します。

```bash
docker run --rm curlimages/curl -s -m 3 -X PUT \
  http://169.254.169.254/latest/api/token \
  -H 'X-aws-ec2-metadata-token-ttl-seconds: 60'
```

トークン文字列が返ってくれば、コンテナから IMDSv2 に接続できています。

## 原因 2：ツールが IMDSv1 にしか対応していない

IMDSv2 を Required にすると、IMDSv1 しか使えないツールのリクエストにはトークンがないため `401 Unauthorized` が返ります。よくあるのは次のケースです。

- 古いバージョンの AWS CLI
- 古いバージョンの AWS SDK
- 長期間更新されていない CI イメージ

解決策はツールのアップグレードであり、IMDSv2 を Optional に戻すことではありません。

## 原因 3：ファイアウォールルールが 169.254.169.254 をブロックしている

ホストやコンテナプラットフォームによっては、iptables でコンテナから IMDS へのアクセスを意図的にブロックしていることがあります。ホップ制限を変更しても接続できない場合は、ホスト上に `169.254.169.254` 宛ての DROP や REJECT ルールがないか確認してください。

```bash
sudo iptables -S | grep 169.254.169.254
```

## ホップ制限を引き上げる前のセキュリティ上のトレードオフ

ホップ制限を 2 にすると、ホスト上の**すべての**コンテナがインスタンスプロファイルの権限を取得できるようになります。CI Runner の場合、Pipeline を変更できる人なら誰でもこの IAM ロールで AWS を操作できるということです。

状況に応じて選択してください。

1. **IMDSv2 を Optional に戻す**：推奨しません。IMDSv2 の保護を捨てることになります。
2. **ホップ制限を 2 にする**：Runner が信頼できるプロジェクトのみを実行し、インスタンスプロファイルの権限が最小限に絞られている場合に適しています。
3. **ワークロード専用の短期認証情報を使う**：プロジェクトごとに必要な権限が異なる場合は、GitLab の OIDC と `AssumeRoleWithWebIdentity` を組み合わせるか、EKS 上なら [IRSA](/ja/posts/aws-eks-irsa-service-account-iam-role/) / [Pod Identity](/ja/posts/eks-irsa-to-pod-identity-migration/) を使います。長期的な IAM User の Access Key を Runner の環境変数に入れる方法は代替策にしないでください。

> EKS では、AWS はワーカーノードのホップ制限を 1 のままにして、Pod がノードの IAM ロールを取得できないようにすることを推奨しています。Pod の権限は IRSA または Pod Identity で付与します。
{: .prompt-warning}

## まとめ

- EC2 上のコンテナが IAM ロールの権限を取得できない場合は、まず `HttpPutResponseHopLimit` を確認します。Docker bridge ネットワークでは 2 が必要です。
- `401 Unauthorized` の場合はツールが IMDSv1 にしか対応していないので、IMDSv2 を無効にせずツールをアップグレードします。
- ホップ制限を引き上げるとホスト上のすべてのコンテナがインスタンスプロファイルの権限を共有するため、CI Runner のような共用ホストでは慎重に判断してください。
- Launch Template で作成するインスタンスは、Launch Template の Metadata options も忘れずに変更しましょう。

## 参考資料

1. [IAM roles for Amazon EC2](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/iam-roles-for-amazon-ec2.html)
2. [Modify instance metadata options for existing instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-existing-instances.html)
3. [Configure instance metadata options for new instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-new-instances.html)
