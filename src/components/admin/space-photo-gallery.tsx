'use client';

import { useState } from 'react';
import { Camera, Star, X, ZoomIn } from 'lucide-react';
import { ParkingSpacePhoto } from '@/types/database';
import { sortSpacePhotos } from '@/lib/constants/space-labels';

export function AdminSpacePhotoGallery({
  photos,
  title,
}: {
  photos?: ParkingSpacePhoto[] | null;
  title: string;
}) {
  const sorted = sortSpacePhotos(photos);
  const [previewPhoto, setPreviewPhoto] = useState<ParkingSpacePhoto | null>(null);

  if (sorted.length === 0) {
    return (
      <div className="p-4 rounded-xl bg-slate-950 border border-dashed border-slate-800 text-slate-400 text-xs flex items-center gap-2">
        <Camera className="w-4 h-4 text-slate-500 shrink-0" />
        <span>No photos uploaded for this parking space.</span>
      </div>
    );
  }

  return (
    <>
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
            <Camera className="w-3.5 h-3.5 text-cyan-400" />
            <span>Submitted Spot Photos ({sorted.length})</span>
          </span>
          <span className="text-slate-500 text-[10px]">Click any photo to enlarge</span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {sorted.map((ph, idx) => (
            <button
              key={ph.id || idx}
              type="button"
              onClick={() => setPreviewPhoto(ph)}
              className={`group relative rounded-xl overflow-hidden border text-left transition-all ${
                ph.is_primary
                  ? 'border-cyan-500/60 ring-1 ring-cyan-500/30'
                  : 'border-slate-800 hover:border-slate-600'
              }`}
            >
              <img
                src={ph.storage_path}
                alt={`${title} photo ${idx + 1}`}
                className="w-full h-28 object-cover group-hover:scale-105 transition-transform duration-200"
              />
              {ph.is_primary && (
                <span className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-cyan-600/90 text-white text-[9px] font-bold uppercase shadow">
                  <Star className="w-2.5 h-2.5 fill-white" />
                  Cover
                </span>
              )}
              <span className="absolute bottom-1.5 right-1.5 p-1 rounded-md bg-black/70 text-white opacity-0 group-hover:opacity-100 transition-opacity">
                <ZoomIn className="w-3.5 h-3.5" />
              </span>
            </button>
          ))}
        </div>
      </div>

      {previewPhoto && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-sm"
          onClick={() => setPreviewPhoto(null)}
        >
          <div
            className="relative max-w-4xl w-full bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-bold text-white">{title}</span>
                {previewPhoto.is_primary && (
                  <span className="px-2 py-0.5 rounded-full bg-cyan-600/20 text-cyan-300 border border-cyan-500/30 text-[10px] font-bold uppercase">
                    Cover Photo
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setPreviewPhoto(null)}
                className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="bg-black flex items-center justify-center max-h-[75vh]">
              <img
                src={previewPhoto.storage_path}
                alt={title}
                className="max-h-[75vh] w-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
