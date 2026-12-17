'use client';

import dynamic from 'next/dynamic';
import { useLocationContext } from './location-provider';

const DynamicLocationSelectionModal = dynamic(
  () => import('./location-selection-modal').then((m) => m.LocationSelectionModal),
  { ssr: false }
);

export function LocationModalSlot() {
  const { isModalOpen } = useLocationContext();
  if (!isModalOpen) return null;
  return <DynamicLocationSelectionModal />;
}
