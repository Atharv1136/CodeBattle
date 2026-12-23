import React, { lazy, Suspense, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  ArrowRight,
  BarChart3,
  Clock,
  FileSpreadsheet,
  ShieldAlert,
  Server,
  Smartphone,
  Upload,
  QrCode,
  Play,
  Eye,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { Logo } from '../components/Logo';
import { Button, CodeInput, Card } from '../components/ui';
import { MiniRoomDemo } from '../components/MiniRoomDemo';

const DemoEditor = lazy(() => import('../components/DemoEditor'));

const HOW_STEPS = [
  { icon: Upload, title: 'Upload', desc: 'Import MCQs and coding questions from our Excel template — or build them in the editor.' },
  { icon: QrCode, title: 'Share QR', desc: 'Open a room to get a 6-character code and QR students scan from their phone or laptop.' },
  { icon: Play, title: 'Start', desc: 'Watch students arrive in the lobby, then release every question simultaneously on Start.' },
  { icon: Eye, title: 'Watch', desc: 'Track server-graded scores, first-solve marks, and focus alerts in real time.' },
];

const FEATURES = [
  {
    icon: BarChart3,
    title: 'Live leaderboard',
    desc: 'Ranked by score, earliest solve time, fewer wrong tries, and join order — updated live within a second.',
  },
  {
    icon: ShieldAlert,
    title: 'Focus lock',
    desc: 'Detects tab switches, prolonged blur, fullscreen exits, and page reloads. Auto-submits drafts with trainer reinstate.',
  },
  {
    icon: FileSpreadsheet,
    title: 'Excel import',
    desc: 'One structured workbook with sheet, row, and column validation. Optional reference solutions are verified on upload.',
  },
  {
    icon: Clock,
    title: 'Optional timer',
    desc: 'Leave blank for manual end, or set a server-authoritative countdown with +1 and +5 minute extensions.',
  },
  {
    icon: Server,
    title: 'Server grading',
    desc: 'Student submissions run inside an isolated server sandbox (QuickJS WASM on Vercel, isolated-vm on Docker) with zero secrets and strict timeouts.',
  },
  {
    icon: Smartphone,
    title: 'Phone friendly',
    desc: 'Responsive 360px test layout with tabbed views, sticky Run/Submit controls, and a JavaScript symbol key bar.',
  },
];

export default function LandingPage() {
  const navigate = useNavigate();
  const [joinCode, setJoinCode] = useState('');

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (joinCode.length === 6) {
      navigate(`/join/${joinCode}`);
    }
  };

  return (
    <div className="min-h-screen bg-bg text-text flex flex-col">
      {/* Sticky glass nav */}
      <header className="sticky top-0 z-40 px-4 pt-3">
        <nav
          aria-label="Primary"
          className="glass max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 !rounded-2xl"
        >
          <Link to="/" className="focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-soft rounded-lg">
            <Logo size={32} />
          </Link>
          <div className="hidden md:flex items-center gap-6 text-sm text-muted">
            <a href="#how-it-works" className="hover:text-text transition">How it works</a>
            <a href="#features" className="hover:text-text transition">Features</a>
            <a href="#demo" className="hover:text-text transition">Try editor</a>
            <Link to="/help" className="hover:text-text transition">Honest limits</Link>
          </div>
          <div className="flex items-center gap-2">
            <Link to="/join">
              <Button variant="ghost" size="sm" className="hidden sm:inline-flex">Join room</Button>
            </Link>
            <Link to="/auth">
              <Button size="sm">Trainer log in</Button>
            </Link>
          </div>
        </nav>
      </header>

      <main className="flex-1">
        {/* Hero */}
        <section className="hero-backdrop hero-dot-bg pt-14 pb-20 sm:pt-20 sm:pb-24 px-4">
          <div
            aria-hidden="true"
            className="blob-indigo absolute -top-24 -left-20 w-[420px] h-[420px] rounded-full opacity-25 blur-[90px] pointer-events-none"
            style={{ background: '#6366F1' }}
          />
          <div
            aria-hidden="true"
            className="blob-cyan absolute top-16 -right-24 w-[400px] h-[400px] rounded-full opacity-20 blur-[90px] pointer-events-none"
            style={{ background: '#22D3EE' }}
          />

          <div className="relative max-w-6xl mx-auto grid lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-7 space-y-7 min-w-0">
              <motion.h1
                initial={{ opacity: 0, y: 18 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, ease: [0.2, 0.8, 0.2, 1] }}
                className="font-display text-[32px] sm:text-5xl lg:text-[56px] font-bold leading-[1.08] tracking-[-0.03em] text-text"
              >
                Run a live JavaScript test in one room code.
              </motion.h1>

              <motion.p
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, delay: 0.08, ease: [0.2, 0.8, 0.2, 1] }}
                className="text-base sm:text-lg text-muted max-w-xl leading-relaxed"
              >
                Code Battle lets trainers import questions from Excel, host a room with a QR code, grade submissions safely on the server, and keep every student focused on the test page.
              </motion.p>

              <motion.div
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, delay: 0.14, ease: [0.2, 0.8, 0.2, 1] }}
                className="flex flex-wrap items-center gap-4"
              >
                <Link to="/auth?mode=signup">
                  <Button size="lg">
                    Host a test
                    <ArrowRight size={18} />
                  </Button>
                </Link>
                <Link to="/help">
                  <Button variant="ghost" size="lg">How focus lock works</Button>
                </Link>
              </motion.div>

              <motion.form
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, delay: 0.2, ease: [0.2, 0.8, 0.2, 1] }}
                onSubmit={handleJoinSubmit}
                className="glass p-3.5 sm:p-5 flex sm:inline-flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4 w-full sm:w-auto max-w-full"
              >
                <div className="space-y-2 min-w-0">
                  <div className="text-xs font-mono uppercase tracking-wider text-muted">
                    Joining a class? Enter 6-character code
                  </div>
                  <CodeInput
                    value={joinCode}
                    onChange={setJoinCode}
                    onComplete={(code) => navigate(`/join/${code}`)}
                    idPrefix="hero-code"
                  />
                </div>
                <Button
                  type="submit"
                  variant="live"
                  disabled={joinCode.length !== 6}
                  className="sm:self-end shrink-0"
                >
                  Join
                </Button>
              </motion.form>
            </div>

            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.5, delay: 0.12, ease: [0.2, 0.8, 0.2, 1] }}
              className="lg:col-span-5"
            >
              <MiniRoomDemo />
            </motion.div>
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="py-20 px-4 max-w-6xl mx-auto">
          <div className="mb-12 max-w-xl">
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-text mb-3">
              From spreadsheet to live test in minutes.
            </h2>
            <p className="text-muted">
              No student accounts. No IDE installs. Just one room code and a clean, calm exam screen.
            </p>
          </div>

          <div className="relative grid sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {/* Connecting progress line on desktop */}
            <div
              aria-hidden="true"
              className="hidden lg:block absolute top-10 left-12 right-12 h-px bg-border"
            />
            {HOW_STEPS.map((step, idx) => {
              const Icon = step.icon;
              return (
                <motion.div
                  key={step.title}
                  initial={{ opacity: 0, y: 12 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true, amount: 0.1 }}
                  transition={{ duration: 0.25, delay: idx * 0.04 }}
                  className="relative bg-surface border border-border rounded-card p-6 space-y-3"
                >
                  <div className="w-11 h-11 rounded-xl bg-surface-2 border border-border flex items-center justify-center text-live">
                    <Icon size={20} />
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-primary-soft">0{idx + 1}</span>
                    <h3 className="font-display text-lg font-semibold text-text">{step.title}</h3>
                  </div>
                  <p className="text-sm text-muted leading-relaxed">{step.desc}</p>
                </motion.div>
              );
            })}
          </div>
        </section>

        {/* Features bento */}
        <section id="features" className="py-16 px-4 max-w-6xl mx-auto">
          <div className="mb-10 max-w-xl">
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-text mb-3">
              Built for real classroom conditions.
            </h2>
            <p className="text-muted">
              Shared college Wi-Fi, sudden reconnects, infinite loops, and phone screens are handled from the start.
            </p>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {FEATURES.map((f) => {
              const Icon = f.icon;
              return (
                <Card
                  key={f.title}
                  className="hover:-translate-y-0.5 hover:border-primary-soft/40 transition-all duration-200 flex flex-col gap-3"
                >
                  <div className="w-10 h-10 rounded-input bg-surface-2 border border-border flex items-center justify-center text-primary-soft">
                    <Icon size={20} />
                  </div>
                  <h3 className="font-display text-lg font-semibold text-text">{f.title}</h3>
                  <p className="text-sm text-muted leading-relaxed">{f.desc}</p>
                </Card>
              );
            })}
          </div>
        </section>

        {/* Interactive Demo Editor */}
        <section id="demo" className="py-16 px-4 max-w-5xl mx-auto">
          <div className="mb-8 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <h2 className="font-display text-3xl font-bold text-text mb-2">
                Try the browser sandbox right now.
              </h2>
              <p className="text-muted text-sm">
                This is the same Web Worker runner students use with the <strong className="text-text">Run</strong> button (2-second kill timer).
              </p>
            </div>
          </div>

          <Suspense
            fallback={
              <div className="bg-surface border border-border rounded-card h-[260px] flex items-center justify-center text-sm text-muted">
                Loading editor...
              </div>
            }
          >
            <DemoEditor />
          </Suspense>
        </section>

        {/* Honest Trust Section */}
        <section className="py-16 px-4 max-w-5xl mx-auto">
          <Card className="p-6 sm:p-8 grid md:grid-cols-2 gap-8">
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-pass font-medium text-sm">
                <CheckCircle2 size={18} />
                <span>What Code Battle reliably enforces</span>
              </div>
              <ul className="space-y-2 text-sm text-muted leading-relaxed">
                <li>• Server-side grading in an isolated sandbox — hidden test cases and MCQ answers never reach the browser.</li>
                <li>• Server-authoritative timer, submission timestamps, and transactional lock decisions.</li>
                <li>• Detects tab switching, window blur over 1.5s, fullscreen exit, and page reload/leave.</li>
              </ul>
            </div>
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-alert font-medium text-sm">
                <AlertTriangle size={18} />
                <span>Honest limits of any web test</span>
              </div>
              <ul className="space-y-2 text-sm text-muted leading-relaxed">
                <li>• A website cannot block tab switching — it can only detect it and auto-submit/lock.</li>
                <li>• It cannot detect a second phone, notes, or help nearby. Keep an invigilator in the room.</li>
                <li>• Calls or notifications can trigger blur, so trainers can reinstate students with drafts intact.</li>
              </ul>
              <Link to="/help" className="inline-block text-sm text-primary-soft hover:underline pt-1">
                Read full honest limits &amp; help →
              </Link>
            </div>
          </Card>
        </section>

        {/* Final CTA */}
        <section className="py-20 px-4 text-center">
          <div className="max-w-2xl mx-auto space-y-6">
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-text">
              Ready to host your next JavaScript battle?
            </h2>
            <p className="text-muted">
              Create a trainer account, download the Excel template, and open your first room in under 3 minutes.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-4">
              <Link to="/auth?mode=signup">
                <Button size="lg">
                  Create trainer account
                  <ArrowRight size={18} />
                </Button>
              </Link>
              <Link to="/join">
                <Button variant="ghost" size="lg">Join with room code</Button>
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-border py-8 px-4">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-sm text-muted">
          <Logo size={24} />
          <div className="flex items-center gap-6">
            <Link to="/help" className="hover:text-text transition">Help &amp; Honest Limits</Link>
            <Link to="/join" className="hover:text-text transition">Student Join</Link>
            <Link to="/auth" className="hover:text-text transition">Trainer Console</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
