import { redirect } from 'next/navigation';
import { getPortalHomePath, getServerSession } from '@/lib/auth/session';
import { Navbar } from '@/components/ui/navbar';
import { Footer } from '@/components/ui/footer';

export const dynamic = 'force-dynamic';

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession();
  if (session.isAuthenticated) {
    redirect(getPortalHomePath(session.role));
  }

  return (
    <div className="min-h-screen flex flex-col bg-surface-muted/40">
      <Navbar />
      <main className="flex-1 flex flex-col">{children}</main>
      <Footer />
    </div>
  );
}
