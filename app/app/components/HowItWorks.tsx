import { Coins, Lock, Trophy } from "lucide-react";

const steps = [
  {
    icon: Lock,
    title: "Collateral locked",
    body: "Borrower posts wSOL and opens a fixed USDC request.",
    code: "01",
  },
  {
    icon: Coins,
    title: "Rates sealed",
    body: "Lenders lock principal while APR values remain encrypted.",
    code: "02",
  },
  {
    icon: Trophy,
    title: "Lowest wins",
    body: "Arcium reveals only the winning rate and lender slot.",
    code: "03",
  },
];

export function HowItWorks() {
  return (
    <section id="protocol" className="grid gap-3 md:grid-cols-3">
      {steps.map(({ icon: Icon, title, body, code }) => (
        <div key={title} className="umbra-panel p-5">
          <div className="flex items-start justify-between">
            <div className="flex h-10 w-10 items-center justify-center border border-accent/60 bg-accent/10 text-accent">
              <Icon size={18} />
            </div>
            <span className="font-mono text-xs font-bold text-zinc-600">
              NODE {code}
            </span>
          </div>
          <h3 className="mt-7 text-xl font-extrabold uppercase text-white">
            {title}
          </h3>
          <p className="mt-3 font-mono text-xs uppercase leading-6 text-zinc-500">
            {body}
          </p>
        </div>
      ))}
    </section>
  );
}
