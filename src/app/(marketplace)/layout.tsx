import { AdaptiveMarketplaceShell } from '@/components/layout/adaptive-marketplace-shell';

export default function MarketplaceLayout({ children }: { children: React.ReactNode }) {
  return <AdaptiveMarketplaceShell>{children}</AdaptiveMarketplaceShell>;
}
