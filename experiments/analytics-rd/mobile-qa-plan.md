# Native and installed-mobile QA — candidate plan, not implementation

Zerno App exact inspected SHA `b5a0fd44381325c5d7ec2e768e77a72fb06b34e8`: existing `@capacitor/{android,ios,core}` 8.6.x, Android app id `app.andcoffee`, WebView UI, camera permission. Existing `@playwright/test`, API and unit tests stay. BrewMate is a PWA with existing Chromium/WebKit mobile viewport suites, simulated R2 and scales. These do not prove native permissions, OS notification flow, installation, real device Bluetooth or actual hardware use.

| Candidate | Good for | Constraint | Decision |
|---|---|---|---|
| Playwright existing | Web/PWA behavior, network fixtures, regressions, accessibility | Desktop browser simulation isn't installed native experience; Android device support is experimental | Keep |
| Maestro CLI local | Fast native smoke test flows in declarative YAML; OS navigation and permission/notification journeys | Android emulator/device with adb; iOS local needs macOS/Xcode and simulator; physical iOS not assumed | First investigate/rehearse on isolated Android QA APK |
| Appium + WebdriverIO | Deeper native+WebView context switching, system dialogs, platform-specific controls | Android SDK/ADB, extra driver and config; iOS XCUITest requires macOS/Xcode, installed signed test app/appropriate setup for physical devices | Add only if Maestro cannot reliably cover a verified native journey |
| Paid device clouds | Scale actual-device tests | Cost/private app distribution | Not authorized, no use |

Appium isn't a Bluetooth bridge: real R2/scale sensor values need real device/hardware verification. Android emulator UI is not a real BLE confirmation or iOS PWA fix. Native Android debug build may work without Apple costs. No iOS physical distribution or TestFlight promise.

## First safe smoke procedures

- Build **QA-only** Android APK with separate applicationId suffix (e.g. `.qa` after implementing and verifying debug config) and loopback/staging fixture server, not production. Do not assume the suffix exists today. Never clear real installed app data, contact guests, use production login, make a purchase, or send a notification.
- Zerno: open clean QA app; verify brand/guest registration view and back/foreground; exercise QR camera permission dialog and synthetic QR, then return to same brand; verify local test order cutoff/preorder schedule and a mocked notification, no production dispatch. Check installed-app process kill/relaunch and network-off behavior under explicit fixture.
- BrewMate: installed PWA cold launch offline (real Android device if possible), save synthetic cup, switch network off/foreground, timer pause/resume, verify journal and backup import/reload. Separate physical R2 device and exact cup-anchored reading acceptance with user present, no values inferred from simulator.
- Capture device/OS/build SHA, app package and test environment, screenshots, result PASS/FAIL, actual versus simulated evidence. Physical iPhone remains separate manual QA until suitable Mac/device setup available.
- Choose tool after measuring actual reproducibility on same 3 smoke flows: setup time, flakiness, ability to observe permissions and foreground/kill, code overhead. No new CI until a local acceptance is demonstrated.

No Android SDK/adb or mobile device available on the current cloud computer, so no Maestro/Appium installed or native test run. Do not claim the plan is an executed mobile flow.

Sources: [Maestro CLI](https://docs.maestro.dev/maestro-cli), [Android](https://docs.maestro.dev/get-started/supported-platform/android), [iOS](https://docs.maestro.dev/get-started/supported-platform/ios), [Appium Android driver](https://appium.io/docs/en/latest/quickstart/uiauto2-driver/), [WebdriverIO mobile](https://webdriver.io/docs/platforms/mobile), [Playwright Android experimental](https://playwright.dev/docs/next/api/class-android).
