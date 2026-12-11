# BookIt! — Comprehensive Mobile & Web Platform Q&A, Feature Reference & Troubleshooting Guide (Android & iOS)

**Product:** BookIt! — Multi-Tenant Appointment Booking, Professional Scheduling & Business Management Platform  
**Platforms Covered:** Android (Phones & Tablets), iOS / iPadOS (iPhone & iPad), and Responsive Web  
**Compliance Standard:** South African POPIA & GDPR Aligned  
**Version:** 1.0.0 (2026-11-11)

---

## Table of Contents

1. [Executive Summary & Platform Overview](#1-executive-summary--platform-overview)
2. [Mobile Platform Architecture: Android vs. iOS](#2-mobile-platform-architecture-android-vs-ios)
3. [Screen-by-Screen Feature Walkthrough](#3-screen-by-screen-feature-walkthrough)
4. [Frequently Asked Questions (Q&A) — General & Customers](#4-frequently-asked-questions-qa--general--customers)
5. [Frequently Asked Questions (Q&A) — Business Owners, Managers & Staff](#5-frequently-asked-questions-qa--business-owners-managers--staff)
6. [Platform-Specific Q&A — Android Edition](#6-platform-specific-qa--android-edition)
7. [Platform-Specific Q&A — iOS & iPadOS Edition](#7-platform-specific-qa--ios--ipados-edition)
8. [Troubleshooting Guide (Android, iOS & Web)](#8-troubleshooting-guide-android-ios--web)
9. [Demo Personas & Reference Credentials](#9-demo-personas--reference-credentials)
10. [Visual Screenshot Asset Catalogue](#10-visual-screenshot-asset-catalogue)

---

## 1. Executive Summary & Platform Overview

**BookIt!** is an enterprise-grade, multi-tenant appointment booking and business scheduling platform purpose-built for South African service providers — including **Doctors, Salons, Mechanics, Dentists, Spas & Wellness Centers, and Fitness Studios**.

Built on the **TimeTrack** enterprise architecture, BookIt! combines a consumer-friendly 4-step booking experience with rigorous backend guarantees:
- **Atomic Double-Booking Prevention:** Every booking reservation and cancellation executes inside a PostgreSQL ACID transaction (`prisma.$transaction`), guaranteeing two customers can never claim the same slot simultaneously.
- **Real-Time Server-Sent Events (SSE):** Live updates (`booking:created`, `booking:updated`, `slot:created`, `slot:updated`, `provider:updated`) stream instantaneously to connected Android, iOS, and desktop clients without manual page refreshes.
- **Enterprise RBAC & Governance:** Five distinct roles (`master`, `admin`, `manager`, `employee`, `customer`) with cross-tenant isolation, 1-click Master Impersonation, Platform Simulator, and an immutable POPIA-compliant Audit Trail.
- **South African Localization:** Native `R` (ZAR) currency formatting, `Africa/Johannesburg` (SAST, UTC+2) timezone normalization, and POPIA IP redaction.

---

## 2. Mobile Platform Architecture: Android vs. iOS

BookIt! is engineered mobile-first with platform-specific optimizations for both **Android** and **iOS / iPadOS**:

| Capability / Design Aspect | Android Implementation | iOS & iPadOS Implementation |
| --- | --- | --- |
| **Navigation Pattern** | Fixed thumb-zone bottom navigation bar (`Browse`, `Bookings`, `Dashboard`, `Audit`/`Master`, `Profile`) + horizontal pill sub-navigation on phones (`360×800` @ 3x); adaptive top navigation on 7" & 10" tablets. | Fixed bottom navigation bar with `env(safe-area-inset-bottom)` home-indicator clearance on iPhone (`430×932` & `414×736` @ 3x); full desktop-class top navigation bar on iPad Pro 12.9" (`1024×1366` @ 2x). |
| **Installable App / PWA Support** | Web App Manifest (`manifest.json`) with maskable SVG/PNG icons, `#EE361C` status bar theme color, and home-screen shortcut actions (`Browse Businesses`, `My Bookings`, `Provider Dashboard`). | Apple Touch Icon (`/icon.svg`), `apple-mobile-web-app-capable="yes"`, `apple-mobile-web-app-status-bar-style="black-translucent"`, and `apple-mobile-web-app-title="BookIt!"`. |
| **Input & Keyboard UX** | `touch-action: manipulation` across all interactive controls to eliminate 300ms tap delay; contextual numeric/email/tel virtual keyboards. | All form inputs enforce `>= 16px` (`text-base`) base font size on mobile viewports to prevent iOS Safari automatic viewport zoom on focus. |
| **Safe-Area & Notch Handling** | `viewport-fit=cover` with `.safe-top` and `.safe-bottom` utility classes for punch-hole and gesture-bar Android displays. | Full Dynamic Island and Face ID notch clearance via `env(safe-area-inset-top)` and home-bar padding via `env(safe-area-inset-bottom)`. |
| **Real-Time Stream Resilience** | Automatic SSE reconnection when switching back from background or recovering from mobile data handoffs (`Live` / `Sync` pill in top bar). | Automatic SSE re-handshake on iOS Safari foreground resume (`visibilitychange` / stream recovery) with zero lost state. |

---

## 3. Screen-by-Screen Feature Walkthrough

### 3.1 Public Browse Directory (`/`)
- **Screenshot Reference:** `01_Browse_Directory.png`
- **Features:**
  - Instant search across business name, South African city (e.g., Sandton, Rosebank, Cape Town, Stellenbosch, Pretoria), or service keywords (debounced at 200ms).
  - One-tap category filter pills: **All**, **Doctors**, **Salons**, **Mechanics**, **Dentists**, **Spa & Wellness**, **Fitness**, and **Other**.
  - Business cards displaying cover imagery, category badge, city, and tagline.

### 3.2 Provider Detail Page (`/providers/:id`)
- **Screenshot Reference:** `02_Provider_Profile.png`
- **Features:**
  - Full service catalog with duration (`30 min`, `1h`, `1h 30m`) and South African Rand (`R650`, `R1 450`) pricing.
  - Specialist team cards showing each professional's role, bio, and avatar.
  - 7-day working hours table highlighting closed days.
  - Direct contact links (click-to-call phone number, email, website, street address) and sticky mobile **Book now** bar on phones.

### 3.3 Booking Wizard (`/providers/:id/book`)
- **Screenshot Reference:** `03_Booking_Wizard.png`
- **Standard 4-step flow** (salons, healthcare, fitness, tuition, trades, automotive and others):
  - **Step 1 — Service:** Select the desired treatment, consultation, or workshop service.
  - **Step 2 — Professional:** Choose a specific practitioner assigned to that service, or pick **"Any available"** to view all open slots across the team.
  - **Step 3 — Date & Time:** Only start times where the chosen person is free for the **whole service length plus the business buffer** are shown (e.g. a 45-minute haircut never shows a start with only 30 minutes free).
  - **Step 4 — Your Details:** Category details (e.g. job address for trades; registration, VIN, mileage and reason for vehicles) plus contact details. Submitting atomically books every slot the service covers and shows the real end time.
- **Restaurants (3 steps):** 1. date & time (with seats left, e.g. `32/40 seats left`) → 2. party size, optional seating-area preference, celebration, allergies, extras and contact details → 3. review & confirm. Seats are pooled across the whole restaurant and a party reduces seats by its size for the full reservation length. Seating-area requests are not guaranteed.
- **Sports venues (3 steps):** 1. choose a court or an event/open-play session → 2. choose an available time (or see the event's places left) → 3. details & confirm. No service choice is needed for court hire.
- **Group classes** show places left per class (e.g. `3/10 places left`).

### 3.4 Authentication & Account Recovery (`/login`, `/register`, `/forgot-password`)
- **Screenshot References:** `04_Login.png`, `05_Register.png`
- **Features:**
  - `httpOnly` cookie-based JWT session authentication (`bt_token`).
  - Self-service customer registration with a password of your choice (changeable anytime in Profile). Business owners are onboarded by the BookIt! team and receive a unique one-time password that must be changed at first sign-in.
  - Self-service **Forgot Password** lookup that identifies the user's Business Administrator contact and flags the account for temporary password reset.
  - Prominent banners if a business account is suspended (`COMPANY_SUSPENDED`) or if a session was revoked (`SESSION_REVOKED`).

### 3.5 Customer Portal — My Bookings (`/my-bookings`)
- **Screenshot Reference:** `06_Customer_My_Bookings.png`
- **Features:**
  - Divided into **Upcoming** and **Past & Cancelled** appointments.
  - Relative timing badges (`Today`, `Tomorrow`, `In 3 days`) and automated 24-hour reminder indicators (`Reminder sent`).
  - One-tap **Cancel booking** action that immediately releases the reserved time slot back to the public calendar.

### 3.6 Business Owner & Manager Dashboard (`/dashboard/*`)
- **Screenshot References:** `07_Dashboard_Overview.png`, `08_Dashboard_Availability.png`, `09_Dashboard_Services.png`, `10_Dashboard_Team.png`, `11_Business_Settings_Profile.png`
- **Features:**
  - **Overview (`/dashboard`):** Real-time KPI cards (Today's Appointments, Upcoming Bookings, Confirmed Revenue in ZAR, Open Slots), Today's Schedule feed, and filterable All Bookings management (Confirm, Complete, Cancel).
  - **Availability (`/dashboard/availability`):** Single slot creation plus a **Bulk Slot Generator** (date, daily start/end window, slot length, weekly repeat, places per slot, and professional). A batch that overlaps existing availability is refused with **"Cannot add: some slots overlap existing availability."** — no duplicates are created. Restaurants open seat times for the whole restaurant (e.g. 40 seats per time). Sports venues also publish **Events & open play** here (date, time, courts and places); event courts are blocked from ordinary hire, and cancelling an event cancels its sign-ups.
  - **Pending reviews (`/dashboard`):** New customer reviews wait for the business to **Approve** or **Decline**; only approved reviews are public and count towards the rating.
  - **Services (`/dashboard/services`):** Create, edit, activate/deactivate, or delete services; assign specific professionals who perform each service.
  - **Team (`/dashboard/team`):** Manage doctors, stylists, mechanics, dentists, therapists, and trainers with custom avatars and specialties. Adding a staff email creates a staff login with a secure **one-time password shown once** (they must change it at first sign-in); **Reset password** issues a new one-time password and signs them out everywhere. An email that already belongs to another BookIt! account (a customer, another business or a platform operator) can't be added as staff.
  - **Business Profile (`/dashboard/profile`):** Update business name, category, tagline, description, cover image, South African address, and 7-day working hours, or publish/unpublish (`Published` vs. `Draft`). Category settings also live here:
    - **Places** (chairs, rooms, bays, tables…) are **off by default**; switch them on to add, rename or remove your own.
    - **Paid extras** — your own names and ZAR prices; customers see no extras question when none are listed.
    - **Buffer after each booking** (none to 60 minutes) — blocked time for customer, staff and recurring bookings; appointments still show their real end time.
    - **Your wording** — rename what customers see (e.g. "Barber" instead of "Stylist") and set your own **booking question choices** (sports, subjects, service types…; type `none` to hide a question).
    - **Restaurants:** reservation length, preferred seating areas and a **menu PDF** (upload or https link) shown as **View menu** above reviews.
    - **Automotive:** vehicles per day and the drop-off window.

### 3.7 Personal Account Profile (`/profile`)
- **Screenshot Reference:** `12_Account_Settings_Profile.png`
- **Features:**
  - View signed-in identity, role badge, and linked business workspace.
  - Change account password with `pwdEpoch` increment — invalidating stale sessions on other devices while keeping the active device signed in via a freshly issued cookie.

### 3.8 Platform Master Governance (`/master`, `/audit`, `/demo`)
- **Screenshot References:** `13_Master_Console.png`, `14_Immutable_Audit_Trail.png`, `15_Platform_Simulator.png`
- **Features:**
  - **BookIt! Control Center (`/master`):** Cross-tenant KPIs, new business onboarding modal (provisions both the Provider and its Admin user), tenant suspension/reactivation toggle, and 1-click **Impersonate** to troubleshoot any business owner's live dashboard.
  - **Immutable Audit Trail (`/audit`):** Searchable, filterable log of every create/update/delete/status change across the platform with before/after JSON diffs and POPIA-redacted IP addresses.
  - **Platform Simulator (`/demo`):** Operator sandbox allowing Master users to switch between 5 pre-configured personas (Master, Clinic Admin, Salon Manager, Mechanic Manager, Customer) with one tap and return to the Master Console via the top banner.

---

## 4. Frequently Asked Questions (Q&A) — General & Customers

### Q1: Do I need an account to browse businesses or book an appointment?
**A:** You can browse all published South African businesses, view their services and ZAR rates, inspect team members, and start the booking wizard without signing in. To finalize a booking or manage your appointments in **My Bookings**, BookIt! prompts you to sign in or create a free account, preserving your exact place in the booking flow via the `returnTo` parameter.

### Q2: How does BookIt! prevent two people from booking the same time slot?
**A:** When you tap **Confirm booking**, the server locks and verifies the slot inside an atomic PostgreSQL transaction. If another customer booked that slot a millisecond earlier, the transaction safely rejects the duplicate request with a `409 Conflict` message and refreshes the available time slots so you can pick another time.

### Q3: What happens when I cancel an appointment?
**A:** Cancelling an appointment in **My Bookings** (or by the business in their Dashboard) atomically updates the booking status to `cancelled` and resets the associated time slot back to `open` so other customers can reserve it.

### Q4: How do appointment reminders work?
**A:** BookIt! runs an automated background maintenance job every 60 seconds (`server/src/cron.ts`) synchronized to South African Standard Time (`Africa/Johannesburg`). Each business configures its own reminder lead time (1 hour to 48 hours) in **Dashboard → Profile**. When a booking enters that window it receives a reminder timestamp (`reminder_sent_at`, shown as a **Reminder sent** badge) and the reminder is delivered through every channel: the in-app notification bell (live SSE), email (Resend), and **push notifications** — Expo push for the iOS/Android apps and VAPID Web Push for browsers via the `push-sw.js` service worker (works even with the tab closed), mirroring the TimeTrack notification architecture. Tapping a push opens the relevant screen (My Bookings for customers, Dashboard for businesses).

### Q5: How do I switch between Light Mode and Dark Mode?
**A:** Tap the **Sun / Moon** icon in the top header bar on any page (including Login and Register). Your preference is saved locally on your device (`bookit_theme`) and respects your operating system's default appearance until overridden.

---

## 5. Frequently Asked Questions (Q&A) — Business Owners, Managers & Staff

### Q6: How do I list a new business on BookIt!?
**A:** Business accounts are onboarded by the BookIt! platform team (Master-only registration). Customers do not see business menus or a "For businesses" entry; to list a business, contact the team via **Support → Business enquiry**. Once provisioned, the Owner/Admin signs in and manages the workspace from **Dashboard**.

### Q7: What is the fastest way to open availability slots for an entire week or month?
**A:** Go to **Dashboard → Availability** and use the **Bulk Slot Generator**:
1. Choose the team member (restaurants skip this — seats are for the whole restaurant).
2. Choose a **Date** and how many weeks to **Repeat weekly** (1, 2, 4 or 8).
3. Set the daily **From** (e.g., `09:00`), **To** (e.g., `17:00`), and **Slot length** (e.g., `30 min` or `60 min`).
4. Set **Places per slot** (`1` = exclusive booking; more for group classes) or, for restaurants, **Seats at each time**.
5. Tap **Add slots**. If any new slot would overlap availability that already exists for that person, **nothing is added** and you see "Cannot add: some slots overlap existing availability." Remove or adjust the clashing times and try again. Longer services can use several consecutive slots — customers only see start times where the whole service fits.

### Q8: Can I temporarily hide my business from the public directory while setting up services?
**A:** Yes. Go to **Dashboard → Business Profile**, change the **Listing status** from `Published` to `Draft`, and save. While in `Draft` mode, only you (and Platform Masters) can view the business; customers browsing the public directory will not see it until you switch it back to `Published`.

### Q9: How do I assign specific services to specific professionals?
**A:** In **Dashboard → Services**, create or edit a service and check the boxes next to the team members who perform that service. If no specific professionals are checked, any active professional on your team can be selected for that service during booking.

### Q10: What happens when a Platform Master suspends a business?
**A:** If a business is suspended in the Master Console (`isActive: false`), all active sessions belonging to users of that business are immediately blocked by the authentication middleware with a `403 COMPANY_SUSPENDED` code, redirecting them to the login screen with a clear "Business Account Suspended" banner.

---

## 6. Platform-Specific Q&A — Android Edition

### Q11: How do I install BookIt! on my Android phone or tablet?
**A:**
1. Open BookIt! in **Google Chrome** (or Microsoft Edge / Samsung Internet) on your Android device.
2. Tap the browser menu (**⋮**) in the top-right corner and select **Add to Home screen** or **Install app**.
3. BookIt! installs as a standalone app (`display: standalone`) with the red-orange **BookIt!** ticket icon and supports long-press **App Shortcuts** (`Browse Businesses`, `My Bookings`, `Provider Dashboard`).

### Q12: How does the navigation adapt between Android phones and Android 7" / 10" tablets?
**A:**
- **Android Phones (`360×800` viewport / `1080×2400` px):** Displays a fixed 5-item bottom navigation bar for effortless one-handed thumb navigation, plus a horizontally scrollable secondary pill bar. On Provider Detail pages, a sticky bottom bar shows the starting ZAR price and a prominent **Book now** button.
- **Android 7" & 10" Tablets (`600×960` and `800×1280` viewports):** Automatically transitions to the full top header navigation bar and multi-column KPI/provider grids while hiding the phone-only bottom bar.

### Q13: Why does the real-time badge briefly change from `Live` to `Sync` on Android?
**A:** Android's Doze Mode or aggressive OEM battery savers (Samsung One UI, Xiaomi MIUI) pause background network sockets when your screen is off. As soon as you bring BookIt! back to the foreground, the SSE hook (`useSSEConnection`) automatically reconnects within 3 seconds and switches the indicator back to emerald **Live**.

---

## 7. Platform-Specific Q&A — iOS & iPadOS Edition

### Q14: How do I install BookIt! to my iPhone or iPad Home Screen?
**A:**
1. Open BookIt! in **Safari** on iOS or iPadOS.
2. Tap the **Share** button (square with an upward arrow) at the bottom of Safari.
3. Scroll down and tap **Add to Home Screen**, then tap **Add**.
4. BookIt! launches full-screen without Safari's address bar, respecting iPhone Dynamic Island/notch safe areas (`safe-top`) and the bottom Home Indicator (`safe-bottom`).

### Q15: Why doesn't the screen zoom in awkwardly when I tap text inputs on iPhone?
**A:** iOS Safari automatically zooms the page if an `<input>`, `<select>`, or `<textarea>` uses a font size smaller than `16px`. All BookIt! mobile inputs are explicitly styled at `16px` (`text-base` on mobile, `md:text-sm` on desktop) and verified by automated Playwright E2E assertions (`fontSize >= 16`).

### Q16: How does BookIt! handle iOS Safari's Intelligent Tracking Prevention (ITP) and cookies?
**A:** BookIt! serves both the React SPA and the `/api` endpoints from the same origin in production and uses first-party `httpOnly`, `SameSite=Lax`, `Secure` cookies (`bt_token`). Because authentication is strictly first-party and same-origin, iOS Safari ITP never blocks or purges your active login session.

---

## 8. Troubleshooting Guide (Android, iOS & Web)

| Symptom / Error Message | Platform | Root Cause | Resolution Steps |
| --- | --- | --- | --- |
| **"Session Ended — Your password was recently changed or your session was revoked"** | All | Your password was changed on another device (incrementing `pwdEpoch`) or an admin reset your password. | Sign in again with your updated password, or with the one-time password your business administrator gave you after a reset (you'll be asked to choose a new one). |
| **"This email already belongs to another BookIt! account"** (`409 EMAIL_BELONGS_TO_ANOTHER_ACCOUNT`) | All | A business tried to add a staff member using an email that is already a customer, another business's account or a platform operator. | Expected safety behaviour — ask the staff member for a different (work) email for their staff login. |
| **"Business Account Suspended"** banner on Login | All | A Platform Master suspended the business workspace (`isActive: false`). | Contact Platform Support (`support@bookit.co.za` or `+27 11 555 0100`) to restore tenant billing/compliance status. |
| **"This time slot has just been booked by someone else"** (`409 SLOT_UNAVAILABLE`) | All | Another customer completed their booking for that exact slot moments before you submitted. | Pick another open time slot from Step 3 of the Booking Wizard; the slot list refreshes automatically. |
| **Top-right badge stays on `Sync` instead of `Live`** | Android / iOS | Device is offline, on a restricted corporate firewall blocking `text/event-stream`, or in Low Data / Battery Saver mode. | Verify internet connectivity and disable Battery Saver for the browser/app. Standard API actions still work normally while in `Sync` mode. |
| **Image upload fails with "Image exceeds 2MB limit"** | Android / iOS | High-resolution camera photo exceeds the 2MB inline payload cap. | Choose a compressed/cropped image (JPEG, PNG, WebP, or GIF under 2MB) or paste a hosted HTTPS image URL. |
| **"Cross-origin request blocked by CSRF protection"** (`403 ACCESS_DENIED`) | Web / API | Request `Origin` header does not match configured `CORS_ORIGIN`. | Access the app via the official domain configured in `CORS_ORIGIN` rather than an unapproved proxy or IP address. |
| **"Cannot add: some slots overlap existing availability."** (`409 CONFLICT`) | All | One or more requested times overlap open/booked slots for that person on the same date. | Expected safety behaviour — the whole batch is refused so no duplicates are created. Remove or shorten the clashing range and add again. |
| **"Not free for the full length of this service at that time."** (`409 CONFLICT`) | All | The chosen start time does not have enough consecutive free time for the service length (plus the business buffer). | Pick another start time; the time list only shows starts where the whole service fits. |
| **"Not enough seats remain for your party at this time."** (`409 CONFLICT`) | All | Restaurant seats for that time (across the full reservation length) are below the party size. | Choose another time or a smaller party; seat counts update live. |

---

## 9. Demo Personas & Reference Credentials

> **Local/demo seed only.** These shared passwords exist only in databases created by the demo seed. Accounts can't *keep* them — users are prompted to choose a new password. In production, operator accounts are provisioned from `OPERATOR_INITIAL_PASSWORD`, and staff and onboarded business admins always receive a unique one-time password.

All standard demo accounts use password **`Password123`** (Platform Master operator accounts `ricardo@smartpatel.tech`, `raees@smartpatel.tech` and `hassen@smartpatel.tech` use `ChangeMe123!` in the local seed):

| Persona / Business | Email | Alias Email | Role | Default Password |
| --- | --- | --- | --- | --- |
| **Platform Master** (Control Center & Simulator) | `master@smartpatel.co.za` | — | `master` | `Password123` |
| **Ricardo Smart** (Platform Master Operator) | `ricardo@smartpatel.tech` | — | `master` | `ChangeMe123!` |
| **Raees Patel** (Platform Master Operator) | `raees@smartpatel.tech` | — | `master` | `ChangeMe123!` |
| **Hassen** (Platform Master Operator — onboarding) | `hassen@smartpatel.tech` | — | `master` | `ChangeMe123!` |
| **Sandton Medical & Family Clinic** (Doctor, Sandton) | `admin@bookit.com` | `admin@timetrack.com` | `admin` | `Password123` |
| **Atelier Hair & Beauty Studio** (Salon, Rosebank) | `thabo@bookit.com` | `thabo@timetrack.com` | `manager` | `Password123` |
| **Cape Auto Precision Mechanics** (Mechanic, Cape Town) | `ayesha@bookit.com` | `ayesha@timetrack.com` | `manager` | `Password123` |
| **Waterfront Dental Studio** (Dentist, Cape Town) | `pieter@bookit.com` | `pieter@timetrack.com` | `admin` | `Password123` |
| **Fynbos Botanical Spa & Wellness** (Spa, Stellenbosch) | `naledi@bookit.com` | `naledi@timetrack.com` | `admin` | `Password123` |
| **Highveld Performance Fitness** (Fitness, Pretoria) | `riaan@bookit.com` | `riaan@timetrack.com` | `admin` | `Password123` |
| **Sipho Ndlovu** (Customer Account) | `sipho@bookit.com` | `sipho@timetrack.com` | `customer` | `Password123` |
| **Lerato Dlamini** (Customer Account) | `lerato@bookit.com` | `lerato@timetrack.com` | `customer` | `Password123` |

---

## 10. Visual Screenshot Asset Catalogue

All screenshots are stored in `store-assets/` organized by OS and form factor:

### Android Screenshot Sets
- **Android Phone 20:9 (`1080×2400` px):** [`store-assets/android/phone-1080x2400/`](../store-assets/android/phone-1080x2400/)
- **Android 7" Tablet (`1200×1920` px):** [`store-assets/android/tablet-7in/`](../store-assets/android/tablet-7in/)
- **Android 10" Tablet (`1600×2560` px):** [`store-assets/android/tablet-10in/`](../store-assets/android/tablet-10in/)

### iOS & iPadOS Screenshot Sets
- **iPhone 6.7" Super Retina XDR (`1290×2796` px):** [`store-assets/ios/iphone-6.7/`](../store-assets/ios/iphone-6.7/)
- **iPhone 5.5" Retina Display (`1242×2208` px):** [`store-assets/ios/iphone-5.5/`](../store-assets/ios/iphone-5.5/)
- **iPad Pro 12.9" Display (`2048×2732` px):** [`store-assets/ios/ipad-12.9/`](../store-assets/ios/ipad-12.9/)

### Store Brand Graphics
- **512×512 Google Play App Icon:** [`store-assets/graphics/app-icon-512x512.png`](../store-assets/graphics/app-icon-512x512.png)
- **1024×1024 Apple App Store Icon:** [`store-assets/graphics/app-icon-1024x1024.png`](../store-assets/graphics/app-icon-1024x1024.png)
- **1024×500 Feature Banner:** [`store-assets/graphics/feature-graphic-1024x500.png`](../store-assets/graphics/feature-graphic-1024x500.png)
