"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCoachAccess } from "@/lib/useCoachAccess";

type IconProps = { active: boolean };

const svg = (children: React.ReactNode, active: boolean) => (
  <svg
    viewBox="0 0 24 24"
    className="size-6"
    fill="none"
    stroke="currentColor"
    strokeWidth={active ? 2.2 : 1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    {children}
  </svg>
);

const HomeIcon = ({ active }: IconProps) =>
  svg(
    <>
      <path
        d="M12 3.5 3 11.2h2.5V20a.5.5 0 0 0 .5.5h3.6v-5.4h4.8v5.4H18a.5.5 0 0 0 .5-.5v-8.8H21Z"
        fill={active ? "currentColor" : "none"}
      />
    </>,
    active,
  );

/** Dumbbell: plates fill in when selected. */
const DumbbellIcon = ({ active }: IconProps) =>
  svg(
    <>
      <path d="M8 12h8" />
      <rect x="4.5" y="7" width="3.5" height="10" rx="1.2" fill={active ? "currentColor" : "none"} />
      <rect x="16" y="7" width="3.5" height="10" rx="1.2" fill={active ? "currentColor" : "none"} />
      <path d="M2.5 10v4M21.5 10v4" />
    </>,
    active,
  );

/** Food: an apple, filled when selected. */
const AppleIcon = ({ active }: IconProps) =>
  svg(
    <>
      <path d="M12 7.5c-1.2-.9-2.6-1.2-4-.9-2.6.5-4 2.8-3.5 6.2.5 3.6 2.8 7.7 5 7.7.9 0 1.6-.6 2.5-.6s1.6.6 2.5.6c2.2 0 4.5-4.1 5-7.7.5-3.4-.9-5.7-3.5-6.2-1.4-.3-2.8 0-4 .9Z" fill={active ? "currentColor" : "none"} />
      <path d="M12 7.5c0-2.3 1.2-3.8 3-4.3" />
    </>,
    active,
  );

const TrendIcon = ({ active }: IconProps) =>
  svg(
    <>
      <path d="M3 4v15.5a.5.5 0 0 0 .5.5H21" />
      <path d="m7 15 4-4.5 3 3L20 7" />
      <path d="M15.5 7H20v4.5" />
    </>,
    active,
  );

/** Coach: a target, ringed and filled when selected. */
const CoachIcon = ({ active }: IconProps) =>
  svg(
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" />
    </>,
    active,
  );

const ProfileIcon = ({ active }: IconProps) =>
  svg(
    <>
      <circle cx="12" cy="8" r="4" fill={active ? "currentColor" : "none"} />
      <path d="M4.5 20.5c.6-3.6 3.8-6 7.5-6s6.9 2.4 7.5 6" fill={active ? "currentColor" : "none"} />
    </>,
    active,
  );

const TABS: { href: string; label: string; Icon: (p: IconProps) => React.ReactElement; beta?: boolean }[] = [
  { href: "/", label: "Home", Icon: HomeIcon },
  { href: "/food", label: "Food", Icon: AppleIcon },
  { href: "/exercises", label: "Exercises", Icon: DumbbellIcon },
  { href: "/coach", label: "Coach", Icon: CoachIcon, beta: true },
  { href: "/progress", label: "Progress", Icon: TrendIcon },
  { href: "/profile", label: "Profile", Icon: ProfileIcon },
];

export function TabBar() {
  const path = usePathname();
  const coachBeta = useCoachAccess();
  return (
    // transform-gpu gives the bar its own layer so iOS Safari keeps it pinned to the bottom while the page scrolls.
    <nav className="fixed bottom-0 inset-x-0 z-40 transform-gpu bg-bg/90 backdrop-blur border-t border-border pb-safe">
      <ul className="flex max-w-lg mx-auto">
        {TABS.map(({ href, label, Icon, beta: isBeta }) => {
          const beta = isBeta && coachBeta; // only Coach beta testers see the badge
          const active = href === "/" ? path === "/" || path.startsWith("/history") : path.startsWith(href);
          return (
            <li key={href} className="flex-1 min-w-0">
              <Link href={href} aria-label={beta ? `${label}, beta` : undefined} className={`flex flex-col items-center gap-0.5 px-1 pt-2 text-[11px] ${active ? "text-accent font-semibold" : "text-muted"}`}>
                <span className="relative">
                  <Icon active={active} />
                  {beta && (
                    <span aria-hidden className="absolute -top-1 -right-4 rounded-full bg-accent px-1 text-[9px] font-semibold uppercase leading-3 text-accent-ink">
                      Beta
                    </span>
                  )}
                </span>
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
