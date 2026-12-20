[Health and notifications](README.md) / [API guides](../README.md)

# Read and change preferences

- [Read preferences](#read-preferences)
- [Save preferences](#save-preferences)

## Read preferences

Reference SYSTEM-05

`GET /api/notification-preferences`

Traced directly to [`backend/Controllers/NotificationPreferences/get.js`](../../../backend/Controllers/NotificationPreferences/get.js), [`backend/Services/NotificationServices/notificationPreferenceService.js`](../../../backend/Services/NotificationServices/notificationPreferenceService.js), [`backend/models/NotificationPreference.js`](../../../backend/models/NotificationPreference.js), and [`frontend/src/api/notificationPreferencesApi.js`](../../../frontend/src/api/notificationPreferencesApi.js).

Provides a registry-complete view of an authenticated user's notification preferences. Resolves enabled states and preview policies (`device`, `generic`, `detailed`) for every registered notification type, merges quiet-hours configurations, and delivers UI metadata (`label`, `description`) directly within the response payload so the settings interface never needs hardcoded notification definitions.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `GET` |
| **Path** | `/api/notification-preferences` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.get('/notification-preferences', verifyToken, getNotificationPreferences)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `getNotificationPreferences` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `apiLimiter` (100 requests per 15 minutes per IP/User) |
| **React Hook** | `useNotificationPreferencesQuery()` in `frontend/src/hooks/queries/` |

### Execution Sequence

#### Stage 1: UI Request & Security Gate
1. User navigates to Notification Preferences in the sidebar or top navigation.
2. `useNotificationPreferencesQuery()` fires via React Query.
3. Express validates JWT and binds `req.userId`.

#### Stage 2: Database Lookup & Defaults Merge
4. Service queries `NotificationPreference.findOne({ userId }).lean()`.
5. **Registry Defaults Merge**:
   - Loops over canonical types: `recurring-expense`, `recurring-expense-ended`, `category-budget-alert`.
   - If a type was never saved by the user (or was added after their last save), it falls back to `DEFAULT_TYPE_PREFERENCE` (`{ enabled: true, preview: "device" }`).
   - Merges saved quiet hours with `DEFAULT_QUIET_HOURS` (`{ enabled: false, start: "22:00", end: "07:00", timeZone: null }`).

#### Stage 3: Response Construction
6. Appends `typeMeta: NOTIFICATION_TYPE_META` (user-friendly labels and descriptions).
7. Responds with `200 OK` and complete data structure.

### HTTP API Specification

#### 4.1 Request Example

```http
GET /api/notification-preferences HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <valid_jwt_token>
```

#### 4.2 Response (200 OK)

```json
{
  "message": "Success",
  "success": true,
  "data": {
    "types": {
      "recurring-expense": {
        "enabled": true,
        "preview": "device"
      },
      "recurring-expense-ended": {
        "enabled": true,
        "preview": "device"
      },
      "category-budget-alert": {
        "enabled": true,
        "preview": "detailed"
      }
    },
    "quietHours": {
      "enabled": true,
      "start": "22:00",
      "end": "07:00",
      "timeZone": "Asia/Kolkata"
    },
    "updatedAt": "2026-05-18T10:14:00.000Z",
    "typeMeta": {
      "recurring-expense": {
        "label": "Recurring expense logged",
        "description": "When a recurring expense is automatically added for you."
      },
      "recurring-expense-ended": {
        "label": "Recurring expense ended",
        "description": "When a recurring expense reaches its end date and stops."
      },
      "category-budget-alert": {
        "label": "Category budget alerts",
        "description": "When spending in a category reaches 90% of its budget or goes over it."
      }
    }
  }
}
```

### Key Invariants

> [!NOTE]
> **Forward Compatibility**: New notification types added to `backend/utils/notificationTypes.js` automatically propagate to existing user accounts with default settings upon read, preventing missing property errors in the frontend.

## Save preferences

Reference SYSTEM-06

`PUT /api/notification-preferences`

Traced directly to [`backend/Controllers/NotificationPreferences/update.js`](../../../backend/Controllers/NotificationPreferences/update.js), [`backend/Services/NotificationServices/notificationPreferenceService.js`](../../../backend/Services/NotificationServices/notificationPreferenceService.js), [`backend/models/NotificationPreference.js`](../../../backend/models/NotificationPreference.js), and [`frontend/src/hooks/mutations/useSaveNotificationPreferencesMutation.js`](../../../frontend/src/hooks/mutations/useSaveNotificationPreferencesMutation.js).

Updates an authenticated user's notification preferences. Supports partial saves for individual notification types and/or quiet-hours schedules, enforces strict IANA time zone validation, validates 24-hour time string formats, and merges updates onto existing preferences without overwriting unconfigured defaults.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `PUT` |
| **Path** | `/api/notification-preferences` |
| **Mount** | `app.use("/api", apiLimiter, apiRouter)` in `backend/app.js` |
| **Route Declaration** | `router.put('/notification-preferences', verifyToken, updateNotificationPreferences)` in `backend/Routes/api.routes.js` |
| **Middleware Chain** | `requestIdMiddleware` → `requestMetricsMiddleware` → `helmet` → `cors` → `apiLimiter` → `verifyToken` → `updateNotificationPreferences` |
| **Authentication** | Required — Bearer JWT in `Authorization` header (`req.userId`) |
| **Rate Limiting** | `apiLimiter` (100 requests per 15 minutes per IP/User) |
| **React Mutation** | `useSaveNotificationPreferencesMutation()` in `frontend/src/hooks/mutations/` |

### Execution Sequence

#### Stage 1: UI Mutation & Dispatch
1. User toggles a notification switch, changes preview policy, or edits quiet-hours start/end times.
2. `useSaveNotificationPreferencesMutation` fires Axios `PUT /api/notification-preferences`.
3. Express verifies JWT token and binds `req.userId`.

#### Stage 2: Service Validation Gate
4. Evaluates `validatePayload(body)`:
   - Must provide at least one of `types` or `quietHours`.
   - `types[type].enabled` must be boolean.
   - `types[type].preview` must be one of `["device", "generic", "detailed"]`.
   - `quietHours.start` and `quietHours.end` must match `/^([01]\d|2[0-3]):[0-5]\d$/`.
   - `quietHours.timeZone` tested via `Intl.DateTimeFormat(..., { timeZone })`.
   - Any validation error returns `400 Bad Request` with structured `errorCode` and offending `field`.

#### Stage 3: Partial Merge & Atomic Upsert
5. **Partial Preservation Logic**:
   - Updates are merged onto the *existing* saved document's types rather than the full registry-merged view.
   - Ensures an edit touching one type does not freeze other untouched types to current defaults in MongoDB.
6. Executes atomic upsert:
   ```javascript
   await NotificationPreference.findOneAndUpdate(
     { userId },
     { $set: setOps, $setOnInsert: { userId } },
     { upsert: true, new: true }
   );
   ```

#### Stage 4: Response & Query Invalidation
7. Returns `200 OK` with the full effective preferences.
8. React Query invalidates `queryKeys.notificationPreferences.all`, causing immediate UI re-fetch and synchronizing active toggles.

### HTTP API Specification

#### 4.1 Request Example

```http
PUT /api/notification-preferences HTTP/1.1
Host: api.expense-manager.local
Authorization: Bearer <valid_jwt_token>
Content-Type: application/json

{
  "types": {
    "category-budget-alert": {
      "enabled": true,
      "preview": "detailed"
    }
  },
  "quietHours": {
    "enabled": true,
    "start": "23:00",
    "end": "08:00",
    "timeZone": "Asia/Kolkata"
  }
}
```

#### 4.2 Responses

##### 200 OK — Saved
```json
{
  "message": "Notification preferences saved",
  "success": true,
  "data": {
    "types": {
      "recurring-expense": { "enabled": true, "preview": "device" },
      "recurring-expense-ended": { "enabled": true, "preview": "device" },
      "category-budget-alert": { "enabled": true, "preview": "detailed" }
    },
    "quietHours": {
      "enabled": true,
      "start": "23:00",
      "end": "08:00",
      "timeZone": "Asia/Kolkata"
    },
    "updatedAt": "2026-05-18T10:14:00.000Z"
  }
}
```

##### 400 Bad Request — Invalid Timezone
```json
{
  "message": "quietHours.timeZone must be a valid IANA time zone",
  "success": false,
  "errorCode": "INVALID_QUIET_HOURS_TIME_ZONE"
}
```

### Safety Invariants

> [!IMPORTANT]
> **No Default Freezing**: By merging exclusively onto existing MongoDB document properties, untouched notification types remain unset in the database, allowing future system default changes to take effect seamlessly.
