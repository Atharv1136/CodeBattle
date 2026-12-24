import { Link } from 'react-router-dom';
import { ArrowLeft, ShieldAlert, FileSpreadsheet, Smartphone, Lock } from 'lucide-react';
import { Logo } from '../components/Logo';
import { Card } from '../components/ui';

export default function HelpPage() {
  return (
    <div className="min-h-screen bg-bg text-text">
      <header className="border-b border-border bg-surface/60 backdrop-blur sticky top-0 z-30">
        <div className="max-w-4xl mx-auto px-4 h-16 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-3">
            <Logo size={28} />
          </Link>
          <Link to="/" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-text">
            <ArrowLeft size={16} /> Back home
          </Link>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 py-12 space-y-8">
        <div className="space-y-2">
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-text">
            Help &amp; Honest Limits
          </h1>
          <p className="text-muted">
            How Code Battle handles exams, grading, focus lock, and what a browser can — and cannot — guarantee.
          </p>
        </div>

        <Card className="space-y-4">
          <div className="flex items-center gap-2 text-alert font-display font-semibold text-lg">
            <ShieldAlert size={20} />
            <h2>Honest limits of focus lock</h2>
          </div>
          <ul className="space-y-2.5 text-sm text-muted leading-relaxed">
            <li>• A website <strong className="text-text">cannot block</strong> tab switching. It can only detect it and react (auto-submit drafts and lock the screen).</li>
            <li>• It cannot detect a second phone, a printed sheet, or a friend standing nearby. Always keep an invigilator in the room.</li>
            <li>• iPhone Safari does not offer page fullscreen, so only tab visibility and window blur are checked there.</li>
            <li>• Incoming calls and notification pull-downs can trigger a violation. The rules screen reminds students to enable Do Not Disturb.</li>
            <li>• A determined student can tamper with browser checks. Grading remains trustworthy because it runs inside an isolated server sandbox (<code className="font-mono text-live">quickjs-wasm</code> on Vercel, <code className="font-mono text-live">isolated-vm</code> on Docker).</li>
          </ul>
        </Card>

        <Card className="space-y-4">
          <div className="flex items-center gap-2 text-live font-display font-semibold text-lg">
            <Lock size={20} />
            <h2>Scoring, ranking &amp; reinstate rules</h2>
          </div>
          <ul className="space-y-2.5 text-sm text-muted leading-relaxed">
            <li>• Coding points are awarded only when <strong className="text-text">all</strong> visible and hidden test cases pass.</li>
            <li>• Resubmitting coding questions is unlimited (minimum 5 seconds between manual submits).</li>
            <li>• MCQ answers lock after one submission. Correctness is revealed only after the trainer ends the session.</li>
            <li>• Ranking order: Score (high → low) → time of last solve (early → late) → fewer wrong manual tries → join time.</li>
            <li>• Reinstating a locked student voids only their <code className="font-mono text-text">auto_violation</code> submissions, restores their drafts, resets violations, and preserves earlier manual submissions.</li>
          </ul>
        </Card>

        <Card className="space-y-4">
          <div className="flex items-center gap-2 text-primary-soft font-display font-semibold text-lg">
            <FileSpreadsheet size={20} />
            <h2>Excel template guide</h2>
          </div>
          <p className="text-sm text-muted leading-relaxed">
            Download the template from the Trainer Dashboard. Keep the four sheets (<code className="font-mono text-text">Test</code>, <code className="font-mono text-text">MCQ</code>, <code className="font-mono text-text">Coding</code>, <code className="font-mono text-text">TestCases</code>) with their exact headers. Max 2 MB, `.xlsx` only, up to 100 questions. Every coding question needs at least 1 visible test case (hidden test cases are optional).
          </p>
        </Card>

        <Card className="space-y-3">
          <div className="flex items-center gap-2 text-pass font-display font-semibold text-lg">
            <Smartphone size={20} />
            <h2>Network &amp; device resilience</h2>
          </div>
          <p className="text-sm text-muted leading-relaxed">
            Drafts autosave every 3 seconds of inactivity and survive refreshes or brief Wi-Fi drops. A lost connection shows as disconnected on the trainer monitor and is never counted as a focus violation.
          </p>
        </Card>
      </main>
    </div>
  );
}
