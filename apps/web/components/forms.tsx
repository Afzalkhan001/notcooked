'use client';
import { useActionState, useState } from 'react';
import { createInvite, createProject, createToken, deleteProject, type FormState } from '@/app/actions';

function Message({ state }: { state: FormState }) {
  return state.error ? (
    <p className="note bad" role="alert">
      {state.error}
    </p>
  ) : null;
}

export function CopyBox({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="stack-tight">
      <pre tabIndex={0} aria-label={label}>
        {text}
      </pre>
      <button
        type="button"
        className="btn quiet"
        onClick={async () => {
          await navigator.clipboard.writeText(text);
          setCopied(true);
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

export function NewProject() {
  const [state, action, busy] = useActionState(createProject, {});
  return (
    <form action={action} className="stack-tight">
      <div className="row">
        <label>
          Project name
          <input name="name" defaultValue={state.typed?.name} required maxLength={80} autoComplete="off" />
        </label>
        <label>
          GitHub repository (optional)
          <input name="repo" defaultValue={state.typed?.repo} placeholder="owner/name" maxLength={201} autoComplete="off" />
        </label>
        <button className="btn" disabled={busy}>
          Create project
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

export function NewToken({ projectId }: { projectId: string }) {
  const [state, action, busy] = useActionState(createToken, {});
  return (
    <form action={action} className="stack-tight">
      <input type="hidden" name="project" value={projectId} />
      <div className="row">
        <label>
          What it is for
          <input name="name" placeholder="GitHub Actions" required maxLength={60} autoComplete="off" />
        </label>
        <button className="btn" disabled={busy}>
          Create token
        </button>
      </div>
      <Message state={state} />
      {state.secret && (
        <div className="note stack-tight" role="status">
          <p>Copy this token now. It is not shown again.</p>
          <CopyBox text={state.secret} label="New project token" />
        </div>
      )}
    </form>
  );
}

export function NewInvite({ projectId }: { projectId: string }) {
  const [state, action, busy] = useActionState(createInvite, {});
  return (
    <form action={action} className="stack-tight">
      <input type="hidden" name="project" value={projectId} />
      <div>
        <button className="btn quiet" disabled={busy}>
          Create invite link
        </button>
      </div>
      <Message state={state} />
      {state.secret && (
        <div className="note stack-tight" role="status">
          <p>Send this link to your teammate. Anyone who has it can join for the next 7 days.</p>
          <CopyBox text={state.secret} label="Invite link" />
        </div>
      )}
    </form>
  );
}

export function DeleteProject({ projectId, name }: { projectId: string; name: string }) {
  const [state, action, busy] = useActionState(deleteProject, {});
  return (
    <form action={action} className="stack-tight">
      <input type="hidden" name="project" value={projectId} />
      <div className="row">
        <label>
          Type {name} to confirm
          <input name="confirm" required autoComplete="off" />
        </label>
        <button className="btn danger" disabled={busy}>
          Delete project
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}
