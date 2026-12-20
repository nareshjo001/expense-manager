[Documentation](../../README.md) / [API guides](../README.md)

# Authentication and sessions

Start with the sign-in method. Refresh and logout use a session cookie and CSRF checks. Account-wide changes use the signed-in account. See the [router](../../../backend/Routes/auth.routes.js) for middleware order.

| Guide | Tasks |
| --- | --- |
| [Registration and account recovery](access.md) | [Create an account](access.md#create-an-account) · [Verify an OTP](access.md#verify-an-otp) · [Resend an OTP](access.md#resend-an-otp) · [Request a password reset](access.md#request-a-password-reset) · [Reset the password](access.md#reset-the-password) |
| [Sign in and maintain a session](sessions.md) | [Sign in](sessions.md#sign-in) · [Rotate a session](sessions.md#rotate-a-session) · [Sign out](sessions.md#sign-out) · [Restore a session at startup](sessions.md#restore-a-session-at-startup) · [Validate a protected request](sessions.md#validate-a-protected-request) · [Recover from an expired token](sessions.md#recover-from-an-expired-token) · [Clear client session state](sessions.md#clear-client-session-state) |
| [Request or cancel deletion](deletion.md) | [Request account deletion](deletion.md#request-account-deletion) · [Check or cancel deletion](deletion.md#check-or-cancel-deletion) |
