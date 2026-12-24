import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from './components/ui';
import LandingPage from './pages/LandingPage';
import AuthPage from './pages/AuthPage';
import DashboardPage from './pages/DashboardPage';
import TestEditorPage from './pages/TestEditorPage';
import HostRoomPage from './pages/HostRoomPage';
import JoinPage from './pages/JoinPage';
import PlayPage from './pages/PlayPage';
import HelpPage from './pages/HelpPage';
import AiSettingsPage from './pages/AiSettingsPage';
import AiGeneratePage from './pages/AiGeneratePage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: false,
    },
  },
});

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/auth" element={<AuthPage />} />
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/settings/ai" element={<AiSettingsPage />} />
            <Route path="/ai-generate" element={<AiGeneratePage />} />
            <Route path="/tests/:id" element={<TestEditorPage />} />
            <Route path="/host/:sessionId" element={<HostRoomPage />} />
            <Route path="/join" element={<JoinPage />} />
            <Route path="/join/:code" element={<JoinPage />} />
            <Route path="/play" element={<PlayPage />} />
            <Route path="/help" element={<HelpPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  );
}
