import { useSyncExternalStore } from "react";

const storageKey = "fred.credential";
const rejectedKey = "fred.credential-rejected";
// Set while the stored credential is a typed admin secret, the only kind the login form may show again.
const typedKey = "fred.credential-typed";
const listeners = new Set<() => void>();

function read() {
  return localStorage.getItem(storageKey);
}

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

// Clears the stored credential after the controller rejected it, so the login form returns and says why. A rejected admin
// secret moves to this tab's session storage, so the form can show it for correction; a rejected session leaves "".
export function rejectCredential() {
  sessionStorage.setItem(rejectedKey, localStorage.getItem(typedKey) ? read() ?? "" : "");
  forget();
}

// The admin secret the controller rejected last, until the next credential is stored or the next sign-in starts, or null.
// It is "" when the rejected credential was a session, which has nothing to correct.
export function rejectedSecret() {
  return sessionStorage.getItem(rejectedKey);
}

// Drops the rejection once the user starts over, so it never sits next to the outcome of a later attempt.
export function forgetRejection() {
  sessionStorage.removeItem(rejectedKey);
}

function forget() {
  localStorage.removeItem(storageKey);
  localStorage.removeItem(typedKey);
  notify();
}

// The credential stored once per browser: the "session" a GitLab sign-in returned, or the admin "secret" someone typed.
// Calls read it through lib/admin.ts.
export function useCredential() {
  const credential = useSyncExternalStore(subscribe, read, () => null);
  return {
    credential,
    setCredential(value: string, kind: "session" | "secret") {
      forgetRejection();
      if (kind === "secret") localStorage.setItem(typedKey, "1");
      else localStorage.removeItem(typedKey);
      localStorage.setItem(storageKey, value);
      notify();
    },
    clearCredential: forget,
  };
}
