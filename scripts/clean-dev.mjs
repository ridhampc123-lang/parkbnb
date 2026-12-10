import fs from 'node:fs';
import path from 'node:path';

const dotNext = path.resolve(process.cwd(), '.next');
const serverDir = path.join(dotNext, 'server');

// Clean stale build/dev caches cleanly without seeding partial Next.js manifests
try {
  if (fs.existsSync(dotNext)) {
    fs.rmSync(dotNext, { recursive: true, force: true });
  }
} catch {
  try {
    const targets = [
      path.join(dotNext, 'cache'),
      path.join(serverDir, 'vendor-chunks'),
      path.join(serverDir, 'pages'),
    ];
    for (const t of targets) {
      if (fs.existsSync(t)) fs.rmSync(t, { recursive: true, force: true });
    }
  } catch {
    // Non-blocking
  }
}
