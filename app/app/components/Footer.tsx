import Link from "next/link";

export function Footer() {
  return (
    <footer className="border-t border-white/10 bg-[#050505]/90">
      <div className="mx-auto grid max-w-7xl gap-8 px-6 py-10 md:grid-cols-[1.2fr_0.8fr_0.8fr]">
        <div>
          <p className="font-mono text-xs font-bold uppercase text-accent">Obscura // devnet</p>
          <p className="mt-3 max-w-sm text-sm leading-6 text-zinc-500">
            Sealed-rate peer-to-peer lending on Solana, powered by Arcium MPC.
          </p>
        </div>

        <div>
          <p className="font-mono text-xs font-bold uppercase text-white">Product</p>
          <div className="mt-3 space-y-2 font-mono text-xs uppercase text-zinc-500">
            <Link href="/" className="block hover:text-white">
              Browse loan requests
            </Link>
            <Link href="/create" className="block hover:text-white">
              Create loan request
            </Link>
          </div>
        </div>

        <div>
          <p className="font-mono text-xs font-bold uppercase text-white">Links</p>
          <div className="mt-3 space-y-2 font-mono text-xs uppercase text-zinc-500">
            <a
              href="https://docs.arcium.com"
              target="_blank"
              rel="noreferrer"
              className="block hover:text-white"
            >
              Arcium docs
            </a>
            <a
              href="https://rtg.arcium.com/rtg?category=developers"
              target="_blank"
              rel="noreferrer"
              className="block hover:text-white"
            >
              Private Lending RTG
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
