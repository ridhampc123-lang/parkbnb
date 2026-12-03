import { AdaptiveMarketplaceShell } from '@/components/layout/adaptive-marketplace-shell';

export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return <AdaptiveMarketplaceShell>{children}</AdaptiveMarketplaceShell>;
}
