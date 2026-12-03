import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseGuideVideoUrl } from '../src/lib/guides/video-utils';
import { repository } from '../src/lib/db/supabase-repository';

describe('How It Works Guides & Video Walkthrough System', () => {
  describe('Video URL Validation & Safe Embed Parsing', () => {
    it('1. Parses standard YouTube watch URLs and generates embed + thumbnail URLs', () => {
      const parsed = parseGuideVideoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
      assert.deepStrictEqual(parsed, {
        kind: 'youtube',
        embedUrl: 'https://www.youtube.com/embed/dQw4w9WgXcQ?rel=0',
        thumbnailUrl: 'https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
      });
    });

    it('2. Parses short youtu.be and YouTube Shorts URLs', () => {
      const short = parseGuideVideoUrl('https://youtu.be/abcDEF12345');
      assert.strictEqual(short?.kind, 'youtube');
      if (short?.kind === 'youtube') {
        assert.strictEqual(short.embedUrl, 'https://www.youtube.com/embed/abcDEF12345?rel=0');
      }

      const shorts = parseGuideVideoUrl('https://youtube.com/shorts/xyz98765');
      assert.strictEqual(shorts?.kind, 'youtube');
    });

    it('3. Parses Vimeo URLs and direct MP4 streams', () => {
      const vimeo = parseGuideVideoUrl('https://vimeo.com/76979871');
      assert.deepStrictEqual(vimeo, {
        kind: 'vimeo',
        embedUrl: 'https://player.vimeo.com/video/76979871',
      });

      const mp4 = parseGuideVideoUrl('https://cdn.parkbnb.in/guides/booking-flow.mp4');
      assert.deepStrictEqual(mp4, {
        kind: 'direct',
        videoUrl: 'https://cdn.parkbnb.in/guides/booking-flow.mp4',
      });
    });

    it('4. Rejects unsafe javascript: URLs and malformed strings', () => {
      assert.deepStrictEqual(parseGuideVideoUrl('javascript:alert(1)'), { kind: 'invalid' });
      assert.deepStrictEqual(parseGuideVideoUrl('not-a-valid-url'), { kind: 'invalid' });
      assert.strictEqual(parseGuideVideoUrl(''), null);
    });
  });

  describe('Guide CRUD Lifecycle via Repository', () => {
    let createdGuideId = '';

    it('5. Creates a video walkthrough guide and returns it for /how-it-works', async () => {
      const res = await repository.upsertHowItWorksGuide({
        title: 'Gate Entry Walkthrough Video',
        content_type: 'video',
        category: 'driver',
        summary: 'Quick video showing how drivers present their booking pass at residential gates.',
        body: 'Step 1: Open your active booking pass. Step 2: Show the slot identifier to gate security.',
        video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        duration_label: '90 sec watch',
        display_order: 1,
        is_published: true,
      });

      assert.ok(res.guide.id);
      createdGuideId = res.guide.id;

      const published = await repository.getHowItWorksGuides(true);
      assert.ok(published.guides.some((g) => g.id === createdGuideId));
    });

    it('6. Unpublishing a guide hides it from public /how-it-works while keeping it in Admin', async () => {
      await repository.upsertHowItWorksGuide({
        id: createdGuideId,
        title: 'Gate Entry Walkthrough Video',
        content_type: 'video',
        category: 'driver',
        summary: 'Quick video showing how drivers present their booking pass at residential gates.',
        body: 'Updated body steps.',
        video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        is_published: false,
      });

      const publicList = await repository.getHowItWorksGuides(true);
      assert.strictEqual(
        publicList.guides.some((g) => g.id === createdGuideId),
        false
      );

      const adminList = await repository.getHowItWorksGuides(false);
      assert.strictEqual(
        adminList.guides.some((g) => g.id === createdGuideId),
        true
      );
    });

    it('7. Deletes a guide cleanly', async () => {
      const delRes = await repository.deleteHowItWorksGuide(createdGuideId);
      assert.strictEqual(delRes.deleted, true);

      const adminList = await repository.getHowItWorksGuides(false);
      assert.strictEqual(
        adminList.guides.some((g) => g.id === createdGuideId),
        false
      );
    });
  });
});
