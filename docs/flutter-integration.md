# Nimbus 2K27 — Flutter Integration Guide

Base URL: `<host>/api/v1` (e.g., `http://10.0.2.2:3000/api/v1` on Android emulator).

All responses follow a consistent JSON envelope:

```json
// Success
{ "success": true, "data": { ... } }

// Error
{ "success": false, "code": "OPTIONAL_STABLE_CODE", "message": "Human-readable message" }
```

---

## 1. Authentication (Email Sign-In + Token Refresh)

Email sign-in is the active method. Google sign-in stays in the API but answers `503` until the backend sets `GOOGLE_CLIENT_IDS`.

1. **Sign up:** `POST /auth/register` with `{ "email", "password" (8-128 chars), "name" }` returns `201` and a session (same shape as login). Errors: `409 EMAIL_ALREADY_REGISTERED`, `403 RESERVED_EMAIL` (admin addresses), `403 DISALLOWED_EMAIL_DOMAIN`.
2. **Sign in:** `POST /auth/login` with `{ "email", "password" }`. From the Admin Login screen also send `"loginAs": "admin"`; non-admins get `403 ADMIN_ACCESS_DENIED`. Wrong email or password is always `401 INVALID_CREDENTIALS` (same message for both). After 10 failed attempts for one email the API answers `429` for 15 minutes.
3. Use `user.redirectTo` (`student_home` or `admin_dashboard`) to pick the first screen.
   (Google, when enabled: `POST /auth/google` with `{ "idToken": "<google_id_token>" }`.)
3. Store `accessToken` (in memory / secure storage) and `refreshToken` (in `flutter_secure_storage`).
4. Attach `Authorization: Bearer <accessToken>` on authenticated requests.
5. **Token Refresh:** When any API returns `401` with `code: "ACCESS_TOKEN_EXPIRED"`, call:
   `POST /auth/refresh` with `{ "refreshToken": "<stored_refresh_token>" }`.
   * Save **both** the new `accessToken` and the **new** `refreshToken` (tokens rotate on every refresh; replaying an old refresh token revokes all sessions).
   * If `/auth/refresh` returns `401`, clear local tokens and navigate back to the sign-in screen.
6. **Logout:** Call `POST /auth/logout` with `{ "refreshToken": "<stored_refresh_token>" }`, then delete local tokens.

---

## 2. Tab 1 — Events & Attendance CTA

* `GET /events?status=all&limit=20` (attach `Authorization: Bearer <token>` if signed in so `attendance.hasMarked` is populated).
* Show the **Mark Attendance** button when `event.attendance.canMarkAttendance == true`.
* Display `event.points` as the reward badge.
* Note: Showing/hiding the CTA is UX only; the backend enforces all rules on `POST /attendance/scan`.

---

## 3. Presenter Screen — Dynamic QR & Live Count

1. **Start or Resume Session:**
   * Check `GET /events/:eventId/qr-sessions/active` first on screen open.
   * If `data.active == false`, call `POST /events/:eventId/qr-sessions` to start a new session.
2. **Display & Refresh Loop:**
   * Render `data.code.payload` as a QR code (e.g. using `qr_flutter`).
   * Display `data.attendanceCount` (live total attendees) and `data.sessionAttendanceCount`.
   * Start a monotonic timer (`Stopwatch` / `Timer`) for `data.refreshInMs` ms (never use the device wall clock).
   * When the timer fires:
     * Immediately show `data.next.payload` (if non-null) so the screen never freezes during network latency.
     * Call `GET /qr-sessions/:sessionId/code` to get the fresh `code`, `next`, `refreshInMs`, and updated `attendanceCount`.
   * If `GET .../code` returns `410` (`QR_SESSION_REVOKED` or `QR_SESSION_EXPIRED`), stop polling and inform the presenter.
3. **Stop Session:** Call `POST /qr-sessions/:sessionId/revoke`.
4. **View Attendees & Points Awarded:** Call `GET /events/:eventId/attendance?limit=50&offset=0`.

---

## 4. Student Scanner — Mark Attendance

Send the scanned string and a persistent per-install/device ID:

`POST /attendance/scan`
```json
{
  "payload": "<scanned QR string>",
  "deviceId": "<persistent-device-id>"
}
```
*(You can also pass `x-device-id` as an HTTP header.)*

### Handling Scan Responses

| HTTP | `code` | Recommended Flutter UI |
|---|---|---|
| `201` | — | Show success ("Attendance marked! +`pointsAwarded` pts"). Refresh profile/leaderboard. |
| `410` | `QR_CODE_EXPIRED` | Keep camera open and prompt "Code just rotated — scan the current QR on screen". |
| `409` | `ALREADY_MARKED` | Show confirmation ("You already marked attendance for this event"). |
| `409` | `DEVICE_ALREADY_USED` | Show error ("Another account already marked attendance from this device"). |
| `410` | `QR_SESSION_REVOKED` / `QR_SESSION_EXPIRED` | Close scanner ("Attendance session has ended"). |
| `409` | `ATTENDANCE_NOT_OPEN_YET` / `ATTENDANCE_CLOSED` / `EVENT_CANCELLED` | Close scanner and show `message`. |
| `400` | `INVALID_QR` | Show "Invalid QR code" and let user rescan. |
| `429` | `RATE_LIMITED` | Pause scanning for `retryAfterSeconds` seconds. |

---

## 5. Tab 2 — Leaderboards & Points

* **Students Leaderboard:** `GET /leaderboards/students?limit=20&offset=0`
  * Returns `items[]` with `rank`, `id`, `name`, `pictureUrl`, `department`, `yearOfStudy`, `totalPoints`, plus `myRank` when authenticated.
* **Clubs Leaderboard:** `GET /leaderboards/clubs?limit=20&offset=0`
  * Returns `items[]` with `rank`, `id`, `name`, `logoUrl`, `totalPoints`.
* **Points History:** `GET /points/me?limit=20&offset=0`.

---

## 6. Tab 3 — Profile

* `GET /profile/me` — returns identity, `studentProfile`, `isProfileComplete`, `memberships`, `totalPoints`, and `attendance` history.
* `PATCH /profile/me` — updates `rollNumber`, `department`, `yearOfStudy`.
