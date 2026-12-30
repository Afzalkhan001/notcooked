"use client";

import { useTransition } from "react";
import { removeMember, updateMemberRole } from "@/app/teams/[slug]/actions";
import { getInitials } from "@/lib/avatar";

type Member = {
  id: string;
  role: "OWNER" | "MEMBER";
  user: { name: string | null; email: string };
};

export function MemberList({ members, canManage }: { members: Member[]; canManage: boolean }) {
  const [pending, startTransition] = useTransition();

  return (
    <aside>
      <h2>Members</h2>
      <ul>
        {members.map((member) => (
          <li key={member.id}>
            <span className="avatar">{getInitials(member.user.name, member.user.email)}</span>
            {member.user.name ?? member.user.email}
            {canManage && (
              <>
                <select
                  value={member.role}
                  disabled={pending}
                  onChange={(e) => {
                    const role = e.target.value as Member["role"];
                    startTransition(() => updateMemberRole(member.id, role));
                  }}
                >
                  <option value="OWNER">Owner</option>
                  <option value="MEMBER">Member</option>
                </select>
                <button disabled={pending} onClick={() => startTransition(() => removeMember(member.id))}>
                  Remove
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </aside>
  );
}
