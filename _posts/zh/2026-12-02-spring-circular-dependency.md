---
layout: post
title: "Spring 如何解決循環依賴？從三級快取談起"
description: "從循環依賴的形成談起，說明 Spring 三級快取如何讓半成品 Bean 提早曝光、為什麼建構子注入與 prototype 解決不了、三級快取與 AOP 代理的關係，以及實務上依推薦順序的處理方式。"
author: Mark_Mew
categories: [Java]
tags: [Java, Spring, Spring Boot, IoC, Circular Dependency]
keywords: [Java, Spring, Spring circular dependency, 三級快取, singletonFactories, earlySingletonObjects, allow-circular-references, Spring AOP, ObjectProvider]
lang: zh-TW
date: 2026-12-02
mermaid: true
last_modified_at: 2026-12-19
---

**Spring 能解決循環依賴，是因為它把 Bean 的「實例化」和「屬性填充」拆成兩步，物件一 `new` 出來就先透過三級快取曝光半成品的參考，讓另一個 Bean 可以先拿去用。** 這只對 singleton 的 setter 或欄位注入有效；建構子注入和 prototype scope 解決不了，而 Spring Boot 2.6 以後預設 `spring.main.allow-circular-references=false`，即使能解也會直接報錯。第三級快取放的是 `ObjectFactory`，目的是在 AOP 代理時，確保提早拿到的參考和最終放進容器的是同一個代理物件。實務上最好的處理方式是重構拆掉循環，而不是依賴框架容忍。

循環依賴是 Spring 面試的常客，也是實務上很容易踩到的坑。以下從「為什麼」出發，依序說明三級快取的運作方式、解決不了的情況，以及實務上依推薦順序的處理方法。

## 一、什麼是循環依賴

所謂循環依賴，就是 Bean 之間形成一個環：A 依賴 B，B 又依賴 A。下面的程式碼是示意，用來說明循環是怎麼形成的。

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

這種寫法在 Spring 裡其實能跑起來，因為 Spring 有機制能處理「欄位注入」造成的循環。接下來我們就看這個機制是怎麼運作的。

## 二、Spring 如何解決：三級快取

Spring 在 `DefaultSingletonBeanRegistry` 裡維護三個 Map，常被稱為三級快取：

| 層級 | 名稱 | 存放內容 | Bean 的狀態 |
|------|------|----------|-------------|
| 一級 | `singletonObjects` | 完全初始化好的 Bean | 可以直接使用 |
| 二級 | `earlySingletonObjects` | 提早曝光的 Bean 參考（可能是代理） | 半成品，屬性尚未填充 |
| 三級 | `singletonFactories` | `ObjectFactory`，用來產生早期參考 | 尚未產生任何參考 |

以 A、B 互相依賴為例，流程如下：

```mermaid
sequenceDiagram
    participant C as Spring 容器
    participant A
    participant B
    C->>A: 實例化 new A()
    C->>C: A 的 ObjectFactory 放入三級快取
    C->>A: 填充屬性，發現需要 B
    C->>B: 建立 B：實例化 new B()
    C->>C: B 的 ObjectFactory 放入三級快取
    C->>B: 填充屬性，發現需要 A
    B->>C: 向容器要 A
    C->>C: 一、二級未命中，取出三級的 ObjectFactory 執行
    C-->>B: 回傳 A 的早期參考（同時移入二級快取）
    B->>B: 初始化完成
    B-->>C: B 完成
    C->>A: 注入 B，執行 A 的初始化
    C->>C: A 放入一級快取
```

用文字整理一次步驟：

1. 建立 A，先 `new` 出來（實例化）。
2. 把 A 的 `ObjectFactory` 放進三級快取，告訴容器「如果有人要 A 的早期參考，就來這裡拿」。
3. 填充 A 的屬性時發現需要 B，於是開始建立 B。
4. B 同樣先實例化，並把自己的 `ObjectFactory` 放進三級快取。
5. 填充 B 的屬性時發現需要 A。此時 A 還在建立中，一、二級都沒有，於是從三級快取取出 A 的 `ObjectFactory` 執行，拿到 A 的早期參考，並移入二級快取。
6. B 拿到 A 的參考後完成初始化，回到 A 的流程。
7. A 拿到完整的 B，完成初始化，放入一級快取。

以下是簡化的查詢邏輯（非 Spring 原始碼，僅幫助理解）：

```java
// 簡化示意，非 Spring 原始碼
Object getSingleton(String name) {
    Object bean = singletonObjects.get(name);                 // 一級
    if (bean == null) {
        bean = earlySingletonObjects.get(name);               // 二級
    }
    if (bean == null) {
        ObjectFactory<?> factory = singletonFactories.get(name); // 三級
        if (factory != null) {
            bean = factory.getObject();                       // 可能在這裡產生 AOP 代理
            earlySingletonObjects.put(name, bean);
            singletonFactories.remove(name);
        }
    }
    return bean;
}
```

## 三、核心觀念：為什麼「提早曝光」就能解

很多人會以為三級快取的重點是「避免 Bean 被重複建立」。其實單例本來就只會建立一次，真正的關鍵在於：

**Spring 把「實例化」與「屬性填充／初始化」拆成兩個步驟，兩步之間可以先把半成品的參考曝光出去。**

用一句話總結：**只要物件已經 `new` 出來，就可以先把參考交給別人，之後再補完內容。**

B 拿到的 A 雖然還沒填完屬性，但它是同一個物件的參考，所以 A 補完之後，B 看到的也是完整的 A。

如果沒有快取會怎樣？假設 A 正在建立中，B 又來要 A，容器卻找不到任何可用的參考，只能判定「A 正在建立，卻又需要自己完成」，於是拋出 `BeanCurrentlyInCreationException`。三級快取的存在，正是為了讓這條路走得通。

## 四、解決不了的情況

三級快取並非萬能，以下三種情況會直接失敗：

| 情況 | 為什麼不行 | 結果 |
|------|------------|------|
| 建構子注入 | `new A(b)` 需要先有 B，而 B 又需要 A，連半成品 A 都產生不出來，沒有東西可以曝光 | 拋出 `BeanCurrentlyInCreationException`，外層通常包成 `BeanCreationException` |
| prototype scope | 每次取得都建立新物件，不會放進單例快取 | 同樣拋出例外 |
| Spring Boot 2.6+ | 預設 `spring.main.allow-circular-references=false` | 即使三級快取能解，也會直接報錯 |

建構子注入的例子（示意程式碼）：

```java
@Service
public class A {
    private final B b;
    public A(B b) { this.b = b; }   // 建立 A 時就需要 B
}

@Service
public class B {
    private final A a;
    public B(A a) { this.a = a; }   // 建立 B 時就需要 A，兩者無解
}
```

## 五、為什麼要三級？二級不夠嗎？

**沒有 AOP 的時候，二級其實就夠了**，直接把 `new` 出來的原始物件放進二級即可。

問題出在 AOP。假設 A 需要被代理（例如加了 `@Transactional`），那麼 B 拿到的 A 必須是代理物件，而容器最後放進去的也必須是同一個代理。可是正常流程中，代理通常是在初始化的最後階段（`BeanPostProcessor` 的 `postProcessAfterInitialization`）才建立的。

如果每個 Bean 在實例化後就立刻建代理，雖然能解決問題，卻會打亂 Bean 原本的生命週期。所以 Spring 的做法是：

- 三級快取放的是 `ObjectFactory`，而不是直接的物件。
- 只有在「真的被提早參考」時，才呼叫 `getEarlyBeanReference`，讓 `AbstractAutoProxyCreator` 在這時才產生代理，並記錄在 `earlyProxyReferences` 中。
- 沒有循環時，工廠從來不會被呼叫，代理就照正常流程在初始化最後才建立。
- 初始化結束時，Spring 會檢查 `earlyProxyReferences`，如果已經建過代理就不再包第二次。

這樣一來，既能按需提早建立代理，又能確保 B 拿到的 A 與最終放進容器的 A 是同一個物件。這就是第三級存在的理由。

## 六、實務上的解決方法（依推薦順序）

知道原理之後，更重要的是：遇到循環依賴，應該怎麼處理？以下方法依推薦程度排序。下方各段程式碼皆為示意，實際寫法需依專案調整。

| 順序 | 方法 | 特點 | 建議 |
|------|------|------|------|
| 1 | 重構，抽出共用邏輯 | 從設計上斷開環 | 首選 |
| 2 | 事件解耦 | 適合「通知」類的互動 | 很常用 |
| 3 | `@Lazy` | 快速解決，但環仍存在 | 過渡用 |
| 4 | `ObjectProvider<B>` | 需要時才取得，控制較細 | 可替代 `@Lazy` |
| 5 | 改用 setter 或欄位注入 | 仍需搭配第 6 點 | 不建議 |
| 6 | `spring.main.allow-circular-references=true` | 直接關掉檢查 | 最後手段，僅作升級時的暫時過渡 |

### 1. 重構：抽出第三個 Service

假設 `OrderService` 與 `UserService` 互相呼叫，兩者都需要計價邏輯。與其讓兩者互相依賴，不如把共用部分抽出來：

```java
@Service
public class PricingService {
    public BigDecimal calculate(Order order) {
        // 共用的計價邏輯
        return ...;
    }
}

@Service
public class OrderService {
    private final PricingService pricingService;   // 單向依賴
    public OrderService(PricingService pricingService) {
        this.pricingService = pricingService;
    }
}

@Service
public class UserService {
    private final PricingService pricingService;   // 單向依賴
    public UserService(PricingService pricingService) {
        this.pricingService = pricingService;
    }
}
```

環斷開後，依賴關係變成有向無環圖，問題從根本消失。

### 2. 事件解耦

如果 A 只是要「通知」B 做某件事，而不是直接呼叫，可以改用事件：

```java
@Service
public class OrderService {
    private final ApplicationEventPublisher publisher;

    public OrderService(ApplicationEventPublisher publisher) {
        this.publisher = publisher;
    }

    public void createOrder(Order order) {
        // 業務邏輯...
        publisher.publishEvent(new OrderCreatedEvent(order.getId()));
    }
}

@Component
public class PointListener {
    @EventListener
    public void onOrderCreated(OrderCreatedEvent event) {
        // 累積會員點數
    }
}
```

`OrderService` 不再依賴 `PointListener`，依賴方向只剩一條。預設的 `@EventListener` 是同步執行，若不希望阻塞主流程，可以加上 `@Async`。

### 3. `@Lazy` 注入代理物件

```java
@Service
public class A {
    private final B b;
    public A(@Lazy B b) {     // 注入的是代理，真正呼叫方法時才取得 B
        this.b = b;
    }
}
```

`@Lazy` 在建構子注入上也能用，因為注入的是代理而非真正的 B，建立 A 時就不需要 B 存在。但要注意，這只是把問題延後，設計上的環仍然存在，應視為過渡方案。

### 4. `ObjectProvider<B>` 延遲取得

```java
@Service
public class A {
    private final ObjectProvider<B> bProvider;

    public A(ObjectProvider<B> bProvider) {
        this.bProvider = bProvider;
    }

    public void doSomething() {
        bProvider.getObject().work();   // 用到時才向容器取得
    }
}
```

和 `@Lazy` 相比，`ObjectProvider` 的取得時機是明確寫在程式裡的，較容易理解與測試。

### 5. 改用 setter 或欄位注入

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

這種寫法能讓循環依賴在 Spring 5 中順利運作，但在 Boot 2.6 之後仍需搭配第 6 點的設定才能啟動，因此不建議作為新的解法。

### 6. 最後手段：允許循環依賴

```properties
spring.main.allow-circular-references=true
```

這個設定可以讓舊專案在升級 Boot 2.6+ 時先跑起來，但它只是把問題藏起來。建議作為暫時過渡，並規劃後續重構。

## 七、面試追問層次

面試時常會一層一層往下問，可以依照下面的脈絡回答：

1. **Spring 怎麼解決循環依賴？**
   答：透過三級快取，在 Bean 實例化之後、屬性填充之前，就把早期參考曝光出去。
2. **為什麼建構子注入不行？**
   答：建構子注入要求在 `new` 之前就拿到所有依賴，半成品根本還不存在，沒有東西可以提早曝光，因此實例化與初始化分開這件事在這裡無法發揮作用。
3. **為什麼要三級，不能只用二級？**
   答：三級存的是 `ObjectFactory`，目的是讓 AOP 代理只在真正被提早參考時才建立，避免打亂正常的初始化流程，同時確保注入的物件與容器最終的物件是同一個。
4. **實務上怎麼處理？**
   答：優先重構，從設計上斷開環，例如抽出共用 Service 或改用事件。`@Lazy` 只適合作為過渡，不應看到錯誤就一律加上它來消除例外。

## 八、總結

循環依賴在 Spring 中能被解決，是因為三級快取讓「半成品」可以提早被參考。但這是一種技術上的補救，並不是好的設計理由。循環依賴通常代表 Bean 之間的職責切分有問題，遇到時應該先回頭檢視設計，把共用邏輯抽出、把通知改成事件，而不是單純依靠框架容忍。理解三級快取的原理能幫助我們在面試與除錯時說得清楚；而真正能避免問題的，是在設計階段就讓依賴保持單向。
