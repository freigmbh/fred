import { useAction, useQuery } from "convex/react";
import { CircleAlertIcon, EyeIcon, EyeOffIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Entrance } from "@/components/entrance";
import { Code } from "@/components/marks";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorText } from "@/lib/admin";
import { api, type SessionConfig } from "@/lib/api";
import { forgetRejection, rejectedSecret, useCredential } from "@/lib/credential";
import { clearSignInReturn, readSignInReturn, startSignIn } from "@/lib/gitlab-sign-in";

type Gitlab = NonNullable<SessionConfig["gitlab"]>;

// The sign-in screen, shown instead of every page until a credential is stored. GitLab sign-in comes first where the
// controller has it set up, with the admin secret behind a button; without it the secret form stands alone. A rejected
// secret opens its form for correction, and an ended session says so.
export function Login() {
  const config = useQuery(api.sessions.config, {});
  const signIn = useGitlabSignIn();
  const refused = rejectedSecret();
  const [secretOpen, setSecretOpen] = useState(Boolean(refused));
  if (!config) return <Entrance title="Sign in to FRED">{null}</Entrance>;
  const { gitlab } = config;
  return (
    <Entrance title="Sign in to FRED">
      <Card className="gap-4 p-5">
        {refused === "" ? <Alert>Signed out. Your session ended.</Alert> : null}
        {gitlab ? <GitlabSignIn gitlab={gitlab} signIn={signIn} /> : null}
        {gitlab && !secretOpen
          ? <Button variant="ghost" size="sm" className="self-center text-muted-foreground" onClick={() => setSecretOpen(true)}>Use the admin secret</Button>
          : <SecretForm refused={refused || null} fallback={gitlab !== null} />}
      </Card>
    </Entrance>
  );
}

// One line that says why a sign-in did not hold.
function Alert({ children }: { children: ReactNode }) {
  return <p role="alert" className="flex gap-1.5 text-xs font-medium text-bordeaux"><CircleAlertIcon className="mt-px size-3.5 shrink-0" aria-hidden /><span>{children}</span></p>;
}

// Finishes a GitLab sign-in when this page load is GitLab's redirect back, and starts one on `start`. `busy` covers the
// way to GitLab and the exchange after it; `error` is the one line to show.
function useGitlabSignIn() {
  const exchange = useAction(api.sessions.signIn);
  const { setCredential } = useCredential();
  const [returned] = useState(readSignInReturn);
  const [busy, setBusy] = useState(returned !== null && "grant" in returned);
  const [error, setError] = useState(returned && "error" in returned ? returned.error : null);
  const handled = useRef(false);
  useEffect(() => {
    if (!returned || handled.current) return;
    handled.current = true;
    clearSignInReturn();
    if (!("grant" in returned)) return;
    exchange(returned.grant).then(({ credential }) => setCredential(credential, "session"), (cause: unknown) => {
      setError(errorText(cause, "Sign-in failed. Try again."));
      setBusy(false);
    });
  }, [returned, exchange, setCredential]);
  function start(gitlab: Gitlab) {
    forgetRejection();
    setBusy(true);
    setError(null);
    startSignIn(gitlab).catch(() => {
      setError("This browser cannot start a GitLab sign-in. Open FRED over HTTPS.");
      setBusy(false);
    });
  }
  return { busy, error, start };
}

// The button that goes to GitLab, naming the host under it so nobody types a GitLab password anywhere else.
function GitlabSignIn({ gitlab, signIn }: { gitlab: Gitlab; signIn: ReturnType<typeof useGitlabSignIn> }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Button autoFocus size="lg" className="h-9 w-full text-sm" disabled={signIn.busy} onClick={() => signIn.start(gitlab)}>{signIn.busy ? "Signing in…" : "Sign in with GitLab"}</Button>
      {signIn.error ? <Alert>{signIn.error}</Alert> : null}
      <p className="text-xs text-muted-foreground">Your LDAP or standard account on <Code>{new URL(gitlab.authorizeUrl).host}</Code>.</p>
    </div>
  );
}

// The admin secret as a credential: the way in before GitLab sign-in is set up, and the `fallback` under it after, where
// GitLab keeps the primary button. `refused` is the secret the controller rejected last: the field keeps it, selected, so
// it can be revealed and corrected, and says so under the field until the admin edits it.
function SecretForm({ refused, fallback }: { refused: string | null; fallback: boolean }) {
  const { setCredential } = useCredential();
  const [value, setValue] = useState(refused ?? "");
  const [shown, setShown] = useState(false);
  // The rejection belongs to the secret that failed: it clears once the admin types another one.
  const [edited, setEdited] = useState(false);
  const rejected = refused !== null && !edited;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!value.trim()) return;
        setCredential(value.trim(), "secret");
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="secret" className="text-sm">Admin secret</Label>
        <div className="relative">
          <Input id="secret" type={shown ? "text" : "password"} autoComplete="current-password" autoFocus required value={value} className="h-9 pr-10 text-sm" onFocus={(event) => { if (rejected) event.target.select(); }}
            spellCheck={false} aria-invalid={rejected || undefined} aria-describedby="secret-hint"
            onChange={(event) => { setValue(event.target.value); setEdited(true); }} />
          <Button type="button" variant="ghost" size="icon" className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
            aria-label={shown ? "Hide secret" : "Show secret"} aria-pressed={shown} onClick={() => setShown(!shown)}>
            {shown ? <EyeOffIcon /> : <EyeIcon />}
          </Button>
        </div>
        <div id="secret-hint" className="min-h-8 text-xs text-muted-foreground">
          {rejected ? <div className="mb-2"><Alert>Admin secret not accepted.</Alert></div> : null}
          <p>Use this deployment's <Code>ADMIN_SECRET</Code>. Stored in this browser until you sign out.</p>
        </div>
      </div>
      <Button type="submit" size="lg" variant={fallback ? "outline" : "default"} className="h-9 w-full text-sm" disabled={!value.trim()}>Sign in</Button>
    </form>
  );
}
