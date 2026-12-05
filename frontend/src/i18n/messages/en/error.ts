import type chinese from '../zh-CN/error';

export default {
  "error.retry": "The request failed. Try again.",
  "error.login": "Sign-in failed. Check your username and password and try again.",
  "error.unauthorized": "Authentication failed. Check the credentials for this action.",
  "error.access_denied": "Your account does not have permission to perform this action.",
  "error.csrf_denied": "The request came from another site. Try again from this console.",
  "error.rate_limited": "Too many requests. Try again shortly.",
  "error.invalid": "The request is invalid. Check the values and try again.",
  "error.target_busy": "An operation is already running on this target.",
  "error.secret_unavailable": "The required secret version is unavailable.",
  "error.not_found": "Resource not found.",
  "error.recovery": "The deployment is waiting for recovery.",
  "error.unavailable": "The service is unavailable. Try again shortly.",
  "error.http": "Request failed (HTTP {status}).",
  "error.gateway": "The service returned HTTP {status}. Check the gateway connection."
} as const satisfies Record<keyof typeof chinese, string>;
