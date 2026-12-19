---
layout: post
title: "Spring の循環参照はどう解決されるのか：3層キャッシュから読み解く"
description: "循環参照がなぜ生まれるのかから出発し、Spring の3層キャッシュが途中段階の Bean を早期に公開する仕組み、コンストラクタインジェクションや prototype スコープで解決できない理由、キャッシュと AOP プロキシの関係、そして実務で推奨順に対処する方法を解説します。"
author: Mark_Mew
categories: [Java]
tags: [Java, Spring, Spring Boot, IoC, Circular Dependency]
keywords: [Java, Spring, Spring 循環参照, 3層キャッシュ, singletonFactories, earlySingletonObjects, allow-circular-references, Spring AOP, ObjectProvider]
lang: ja
date: 2026-12-02
mermaid: true
last_modified_at: 2026-12-19
---

**Spring が循環参照を解決できるのは、Bean の「インスタンス化」と「プロパティの設定」を 2 段階に分け、オブジェクトを `new` した時点で途中段階の参照を3層キャッシュ経由で先に公開し、もう一方の Bean が先に使えるようにしているからです。** これが効くのは singleton の setter インジェクションやフィールドインジェクションだけです。コンストラクタインジェクションと prototype スコープは解決できず、Spring Boot 2.6 以降はデフォルトで `spring.main.allow-circular-references=false` のため、解決できる場合でもそのままエラーになります。3層目のキャッシュに `ObjectFactory` を置くのは、AOP プロキシが必要な場合に、早期に渡した参照とコンテナに最終的に登録されるオブジェクトを同じプロキシにそろえるためです。実務では、フレームワークに許容させるより、リファクタリングで循環をなくすのが最善です。

循環参照は Spring の面接で頻出のテーマであり、実務でも踏みやすい落とし穴です。以下では「なぜ」を出発点に、3層キャッシュの仕組み、解決できないケース、そして実務で推奨順に試す対処法を順に説明します。

## 1. 循環参照とは

循環参照とは、Bean 同士が環状に依存している状態のことです。A が B に依存し、B がまた A に依存しています。以下のコードは、そのような循環がどのように形成されるかを示したイメージです。

```java
@Service
public class A {
    @Autowired
    private B b;
}

@Service
public class B {
    @Autowired
    private A a;
}
```

このコードは実際に Spring で動作します。フィールドインジェクションによって生じる循環を処理する仕組みが Spring に備わっているからです。次のセクションでは、その仕組みがどう動くかを見ていきます。

## 2. Spring の解決方法：3層キャッシュ

`DefaultSingletonBeanRegistry` は3つの Map を保持しており、これを一般に3層キャッシュと呼びます。

| 層 | 名前 | 格納される内容 | Bean の状態 |
|----|------|----------------|-------------|
| 1 | `singletonObjects` | 初期化が完全に終わった Bean | そのまま使用できる |
| 2 | `earlySingletonObjects` | 初期化の途中で早期に公開された Bean の参照（プロキシの場合もある） | 半完成。プロパティは未設定 |
| 3 | `singletonFactories` | 早期参照を生成する `ObjectFactory` | まだ参照は生成されていない |

A と B が互いに依存している場合の流れは次のとおりです。

```mermaid
sequenceDiagram
    participant C as Spring コンテナ
    participant A
    participant B
    C->>A: インスタンス化 new A()
    C->>C: A の ObjectFactory を3層キャッシュへ格納
    C->>A: プロパティを設定、B が必要と判明
    C->>B: B を生成：インスタンス化 new B()
    C->>C: B の ObjectFactory を3層キャッシュへ格納
    C->>B: プロパティを設定、A が必要と判明
    B->>C: コンテナに A を要求
    C->>C: 1層・2層はミス、3層の ObjectFactory を実行
    C-->>B: A の早期参照を返す（同時に2層へ移動）
    B->>B: 初期化完了
    B-->>C: B 完了
    C->>A: B を注入し、A の初期化を実行
    C->>C: A を1層キャッシュへ格納
```

手順を文章で整理すると次のようになります。

1. A を `new` で生成します（インスタンス化）。
2. A の `ObjectFactory` を3層キャッシュへ格納します。これは「誰かが A の早期参照を必要としたら、この工場から取得せよ」という意味です。
3. A のプロパティを設定する際に B が必要だと判明するので、B の生成を始めます。
4. B も同様にインスタンス化し、自身の `ObjectFactory` を3層キャッシュへ格納します。
5. B のプロパティを設定する際に A が必要だと判明します。A はまだ生成途中で、1層にも2層にもないため、3層キャッシュから A の `ObjectFactory` を実行し、A の早期参照を取得して2層へ移します。
6. B は A の参照を受け取り、初期化を完了します。制御は A の流れに戻ります。
7. A は完全な B を受け取って初期化を完了し、1層キャッシュへ格納します。

以下は簡略化したルックアップのロジックです（Spring のソースコードではなく、理解のための示意です）。

```java
// Simplified sketch, not Spring source code
Object getSingleton(String name) {
    Object bean = singletonObjects.get(name);                 // 1層
    if (bean == null) {
        bean = earlySingletonObjects.get(name);               // 2層
    }
    if (bean == null) {
        ObjectFactory<?> factory = singletonFactories.get(name); // 3層
        if (factory != null) {
            bean = factory.getObject();                       // ここで AOP プロキシが生成されることもある
            earlySingletonObjects.put(name, bean);
            singletonFactories.remove(name);
        }
    }
    return bean;
}
```

## 3. 核心となる考え方：なぜ「早期公開」で解決できるのか

3層キャッシュの目的は Bean の二重生成を防ぐことだと考える人が多いようです。しかし、シングルトンはもともと一度しか生成されません。本当のポイントは次のとおりです。

**Spring は「インスタンス化」と「プロパティ設定・初期化」を2つのステップに分けており、その間に途中段階のオブジェクトの参照を公開できます。**

一言でまとめると、**オブジェクトが `new` で生成されてさえいれば、その参照を先に渡し、中身は後から埋めればよい**ということです。

B が受け取る A は、まだプロパティが設定されていません。しかし、同じオブジェクトへの参照であるため、A の初期化が完了すれば、B からも完全な A が見えます。

キャッシュがなかった場合はどうなるでしょうか。A が生成途中のときに B が A を要求すると、コンテナは利用可能な参照を提供できません。そこで「A は生成途中なのに、自分自身の完成を待たなければならない」と判断し、`BeanCurrentlyInCreationException` をスローします。3層キャッシュは、この経路を成立させるために存在しています。

## 4. キャッシュでも解決できないケース

3層キャッシュは万能ではありません。次の3つのケースでは確実に失敗します。

| ケース | 失敗する理由 | 結果 |
|--------|--------------|------|
| コンストラクタインジェクション | `new A(b)` には先に B が必要で、B は A を必要とします。途中段階の A すら生成できず、公開するものがありません。 | `BeanCurrentlyInCreationException` をスロー。通常は `BeanCreationException` でラップされます |
| prototype スコープ | リクエストごとに新しいオブジェクトを生成し、シングルトンのキャッシュには格納されません。 | 同様に例外をスロー |
| Spring Boot 2.6 以降 | デフォルトは `spring.main.allow-circular-references=false` | 3層キャッシュで解決できる場合でも、起動時に失敗します |

コンストラクタインジェクションの例（イメージ用のコード）：

```java
@Service
public class A {
    private final B b;
    public A(B b) { this.b = b; }   // A の生成には B が必要
}

@Service
public class B {
    private final A a;
    public B(A a) { this.a = a; }   // B の生成には A が必要。どちらも生成できない
}
```

## 5. なぜ3層なのか？2層では足りないのか？

**AOP がなければ、2層で十分です。** `new` で生成した生のオブジェクトをそのまま2層に入れればよいのです。

しかし AOP があると事情が変わります。たとえば A に `@Transactional` が付いていてプロキシが必要だとします。すると B が受け取る A はプロキシでなければならず、コンテナが最終的に保持するのも同じプロキシでなければなりません。ところが通常の流れでは、プロキシは初期化の最終段階、つまり `BeanPostProcessor` の `postProcessAfterInitialization` で生成されるのが一般的です。

インスタンス化の直後にすべての Bean をプロキシ化すれば循環は解決しますが、Bean 本来のライフサイクルが乱れてしまいます。そこで Spring は次のように動作します。

- 3層キャッシュには、オブジェクトそのものではなく `ObjectFactory` を格納します。
- 実際に早期参照が必要になったときにだけ `getEarlyBeanReference` を呼び出します。このタイミングで `AbstractAutoProxyCreator` がプロキシを生成し、`earlyProxyReferences` に記録します。
- 循環がなければ、工場は呼び出されず、プロキシは通常どおり初期化の最後に生成されます。
- 初期化が終わると、Spring は `earlyProxyReferences` を確認します。すでにプロキシが生成されていれば、二重にラップすることはありません。

こうすることで、プロキシは必要なときにだけ早期に作られ、B が受け取るオブジェクトとコンテナに最終的に格納されるオブジェクトが同一になります。これが3層目が存在する理由です。

## 6. 実務での解決方法（推奨順）

仕組みを理解したら、次に重要なのは実務でどう対処するかです。以下の方法は推奨度の高い順に並べています。このセクションのコードはすべてイメージであり、実際の実装はプロジェクトに合わせて調整してください。

| 順位 | 方法 | 特徴 | 推奨度 |
|------|------|------|--------|
| 1 | リファクタリングして共通ロジックを抽出 | 設計レベルで循環を断ち切る | 第一選択 |
| 2 | イベントによる疎結合化 | 「通知」型のやり取りに適している | よく使われる |
| 3 | `@Lazy` | すぐに解決できるが、循環は残る | 一時的な対応 |
| 4 | `ObjectProvider<B>` | 必要なときに取得でき、制御が細かい | `@Lazy` の代替 |
| 5 | setter またはフィールドインジェクションへの変更 | 項目6の設定も必要 | 非推奨 |
| 6 | `spring.main.allow-circular-references=true` | チェックを完全に無効化する | 最後の手段。アップグレード時の一時的な措置に限る |

### 1. リファクタリング：第3のサービスを抽出する

`OrderService` と `UserService` が互いに呼び出し合い、どちらも価格計算ロジックを必要としているとします。両者が互いに依存する代わりに、共通部分を抽出します。

```java
@Service
public class PricingService {
    public BigDecimal calculate(Order order) {
        // 共通の価格計算ロジック
        return ...;
    }
}

@Service
public class OrderService {
    private final PricingService pricingService;   // 単方向の依存
    public OrderService(PricingService pricingService) {
        this.pricingService = pricingService;
    }
}

@Service
public class UserService {
    private final PricingService pricingService;   // 単方向の依存
    public UserService(PricingService pricingService) {
        this.pricingService = pricingService;
    }
}
```

循環を断ち切ると、依存関係は非巡回有向グラフになり、問題は根本から解消されます。

### 2. イベントによる疎結合化

A が B に何かを直接呼び出すのではなく「通知」するだけでよい場合は、イベントを使うことができます。

```java
@Service
public class OrderService {
    private final ApplicationEventPublisher publisher;

    public OrderService(ApplicationEventPublisher publisher) {
        this.publisher = publisher;
    }

    public void createOrder(Order order) {
        // 業務ロジック...
        publisher.publishEvent(new OrderCreatedEvent(order.getId()));
    }
}

@Component
public class PointListener {
    @EventListener
    public void onOrderCreated(OrderCreatedEvent event) {
        // 会員ポイントを加算
    }
}
```

`OrderService` は `PointListener` に依存しなくなり、依存の方向は一本だけになります。`@EventListener` はデフォルトでは同期的に実行されます。メインの処理をブロックしたくない場合は、`@Async` を付与してください。

### 3. `@Lazy` でプロキシを注入する

```java
@Service
public class A {
    private final B b;
    public A(@Lazy B b) {     // プロキシを注入。実際のメソッド呼び出し時に B を取得
        this.b = b;
    }
}
```

`@Lazy` はコンストラクタインジェクションでも使えます。実際の B ではなくプロキシを注入するため、B がまだ存在しなくても A を生成できます。ただし、これは問題を先送りしているだけです。設計上の循環は残るため、一時的な回避策として扱ってください。

### 4. `ObjectProvider<B>` で遅延取得する

```java
@Service
public class A {
    private final ObjectProvider<B> bProvider;

    public A(ObjectProvider<B> bProvider) {
        this.bProvider = bProvider;
    }

    public void doSomething() {
        bProvider.getObject().work();   // 使用するタイミングでコンテナから取得
    }
}
```

`@Lazy` と比べると、`ObjectProvider` は Bean を取得するタイミングがコード上に明示されるため、理解やテストがしやすくなります。

### 5. setter またはフィールドインジェクションを使う

```java
@Service
public class A {
    private B b;

    @Autowired
    public void setB(B b) {
        this.b = b;
    }
}
```

この書き方では Spring 5 であれば循環参照が動作します。しかし Boot 2.6 以降は、アプリケーションを起動するために項目6の設定が依然として必要です。そのため、新たな解決策としては推奨しません。

### 6. 最後の手段：循環参照を許可する

```properties
spring.main.allow-circular-references=true
```

この設定により、Boot 2.6 以降にアップグレードした既存プロジェクトを一時的に起動できるようになります。ただし、問題を隠しているだけです。一時的な措置として使い、その後のリファクタリングを計画してください。

## 7. 面接での追及パターン

面接では、一段ずつ深く掘り下げる形で質問されることがよくあります。以下の流れで答えると整理して伝えられます。

1. **Spring はどのように循環参照を解決していますか？**
   回答：3層キャッシュを使います。Bean のインスタンス化後、プロパティ設定の前に、早期参照を公開します。
2. **なぜコンストラクタインジェクションでは解決できないのですか？**
   回答：コンストラクタインジェクションでは `new` の前にすべての依存が必要です。途中段階のオブジェクトがまだ存在しないため、早期公開できるものがありません。つまり、インスタンス化と初期化を分けるという仕組みが、ここでは機能しません。
3. **なぜ2層ではなく3層なのですか？**
   回答：3層目には `ObjectFactory` が格納されており、AOP プロキシは実際に早期参照が要求されたときにだけ生成されます。これにより通常の初期化の流れを乱さず、注入されたオブジェクトがコンテナに最終的に保持されるものと同一であることを保証できます。
4. **実務ではどのように対処しますか？**
   回答：まずリファクタリングし、共通サービスの抽出やイベント化によって設計レベルで循環を断ち切ります。`@Lazy` は一時的な措置にとどめ、例外を消すためだけに安易に付けるべきではありません。

## 8. まとめ

Spring が循環参照を解決できるのは、3層キャッシュによって途中段階のオブジェクトを早期に参照できるからです。ただし、これは技術的な回避策であり、良い設計の根拠にはなりません。循環参照は、多くの場合 Bean 間の責務の分割が適切でないことを示しています。遭遇したら、まず設計を見直し、共通ロジックを抽出し、通知をイベントに置き換えてください。フレームワークに循環を許容させるのではなく、根本から解決することが大切です。3層キャッシュの仕組みを理解しておけば、面接やデバッグの場面で説明しやすくなります。そして問題を本当に防げるのは、設計の段階から依存関係を単方向に保つことです。
