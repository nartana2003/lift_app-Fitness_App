"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { ProfileAvatar } from "@/components/ProfileAvatar";
import { getAvatar } from "@/lib/avatar";
import { ageFrom, type Gender } from "@/lib/profile";
import { useProfileForm } from "@/lib/useProfileForm";

const GENDERS: { v: Gender; label: string }[] = [
  { v: "male", label: "Male" },
  { v: "female", label: "Female" },
  { v: "other", label: "Other" },
  { v: "prefer_not", label: "Prefer not to say" },
];

export default function EditProfilePage() {
  const [status, setStatus] = useState<string | null>(null);
  const flash = useCallback((msg: string) => {
    setStatus(msg);
    setTimeout(() => setStatus((cur) => (cur === msg ? null : cur)), 2000);
  }, []);
  const { profile, set, ready, loadFailed } = useProfileForm(flash);
  // undefined while loading, then the photo or null.
  const avatar = useLiveQuery(getAvatar, []);
  const loaded = ready && avatar !== undefined;
  const age = ageFrom(profile.birth_date);

  return (
    <>
      <header className="flex items-center justify-between pt-2">
        <Link href="/profile" className="-ml-2 flex h-11 items-center gap-1 pr-2 font-semibold">
          <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M15 18l-6-6 6-6" />
          </svg>
          Profile
        </Link>
        <span className={`text-xs text-muted transition-opacity ${status ? "opacity-100" : "opacity-0"}`}>{status ?? ""}</span>
      </header>
      <h1 className="text-2xl font-bold tracking-tight mb-4">Edit profile</h1>

      <div className="flex justify-center mb-4">
        <ProfileAvatar avatar={avatar ?? null} name={profile.name} loaded={loaded} className="size-18 text-[26px]" onError={flash} />
      </div>

      {loaded && (
        <div className="space-y-3.5">
          {loadFailed && (
            <p className="text-xs text-muted">Your saved profile could not be loaded yet. It loads when you are signed in and online; changes are kept until then.</p>
          )}
          <Field label="Name">
            <input className="field" autoComplete="name" placeholder="Your name" value={profile.name} onChange={(e) => set("name", e.target.value)} />
          </Field>
          <Field label="Email">
            <input className="field" type="email" autoComplete="email" inputMode="email" placeholder="you@example.com" value={profile.email} onChange={(e) => set("email", e.target.value)} />
          </Field>
          <Field label="Mobile phone">
            <input className="field" type="tel" autoComplete="tel" inputMode="tel" placeholder="+1 555 123 4567" value={profile.phone} onChange={(e) => set("phone", e.target.value)} />
          </Field>
          <Field label="Gender">
            <div className="flex flex-wrap gap-2">
              {GENDERS.map((g) => (
                <button key={g.v} type="button" className={profile.gender === g.v ? "chip-on" : "chip"} onClick={() => set("gender", profile.gender === g.v ? "" : g.v)}>
                  {g.label}
                </button>
              ))}
            </div>
          </Field>
          <Field label={`Date of birth${age !== null ? ` · ${age} years old` : ""}`}>
            <input className="field min-w-0 max-w-full appearance-none text-left" type="date" max={new Date().toISOString().slice(0, 10)} value={profile.birth_date} onChange={(e) => set("birth_date", e.target.value)} />
          </Field>
        </div>
      )}
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs text-muted mb-1">{label}</span>
      {children}
    </label>
  );
}
