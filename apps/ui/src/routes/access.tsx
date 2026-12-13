import { useMutation } from "convex/react";
import { useState } from "react";
import { BoxFooter, Page, PageLoading, PageTitle, Section } from "@/components/group";
import { CallStatus, Empty, OwnerName } from "@/components/marks";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAdminCall, useAdminQuery, useDashboardQuery, type AdminCall } from "@/lib/admin";
import { api, type Person } from "@/lib/api";

// Who may open the admin pages: the admins among the developers FRED knows, and the control that adds one.
export function Access() {
  const people = useAdminQuery(api.admin.access, {});
  const viewer = useAdminQuery(api.sessions.viewer, {});
  const config = useDashboardQuery(api.sessions.config, {});
  const call = useAdminCall();
  const setAdmin = useMutation(api.admin.setAdmin);
  if (!people || !viewer || !config) return <PageLoading />;
  const admins = people.filter((person) => person.admin);
  const change = (person: Person, admin: boolean) => call.run(async (credential) => {
    await setAdmin({ credential, developerId: person.developerId, admin });
    return "";
  }, admin ? "Grant failed" : "Removal failed");
  return (
    <Page>
      <PageTitle title="Access" fact={config.gitlab ? `Sign-in through ${new URL(config.gitlab.authorizeUrl).host}` : "GitLab sign-in is not set up. The admin secret is the only way in."} />
      <Section title={`Admins · ${admins.length}`} className="mt-0">
        <AdminTable admins={admins} self={viewer.developer?.gitlabUserId ?? null} busy={call.busy} onRemove={(person) => void change(person, false)} />
        <GrantFooter candidates={people.filter((person) => !person.admin)} call={call} onGrant={(person) => void change(person, true)} />
      </Section>
    </Page>
  );
}

const nameOf = (person: Person) => person.displayName ?? person.username ?? `id ${person.gitlabUserId}`;

function AdminTable({ admins, self, busy, onRemove }: { admins: Person[]; self: string | null; busy: boolean; onRemove: (person: Person) => void }) {
  if (admins.length === 0) return <Empty>No admins yet. Only the admin secret opens these pages.</Empty>;
  return (
    <Table>
      <TableHeader><TableRow><TableHead className="w-1/2">Admin</TableHead><TableHead>GitLab user</TableHead><TableHead /></TableRow></TableHeader>
      <TableBody>
        {admins.map((person) => (
          <TableRow key={person.developerId}>
            <TableCell className="font-medium"><OwnerName developer={person} />{person.gitlabUserId === self ? <span className="font-normal text-faint"> · you</span> : null}</TableCell>
            <TableCell className="text-faint">{person.username ? `@${person.username}` : `id ${person.gitlabUserId}`}</TableCell>
            <TableCell className="text-right"><Button variant="outline" size="sm" disabled={busy} aria-label={`Remove ${nameOf(person)} as admin`} onClick={() => onRemove(person)}>Remove</Button></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// Picks one of the developers who are not admins yet and grants the role. FRED knows a developer once they signed in or
// one of their MRs was reviewed, so there is nobody to pick before that.
function GrantFooter({ candidates, call, onGrant }: { candidates: Person[]; call: AdminCall; onGrant: (person: Person) => void }) {
  const [picked, setPicked] = useState("");
  const person = candidates.find((candidate) => candidate.developerId === picked);
  return (
    <BoxFooter status={call.error ? <CallStatus call={call} /> : candidates.length === 0 ? <span className="text-faint">Nobody else has signed in or had an MR reviewed yet.</span> : null}>
      <NativeSelect aria-label="Developer" value={person ? picked : ""} disabled={candidates.length === 0} className="max-w-56" onChange={(event) => setPicked(event.target.value)}>
        <NativeSelectOption value="" disabled>Choose a developer</NativeSelectOption>
        {candidates.map((candidate) => <NativeSelectOption key={candidate.developerId} value={candidate.developerId}>{nameOf(candidate)}{candidate.username && candidate.displayName ? ` (@${candidate.username})` : ""}</NativeSelectOption>)}
      </NativeSelect>
      <Button disabled={!person || call.busy} onClick={() => person && onGrant(person)}>Make admin</Button>
    </BoxFooter>
  );
}
