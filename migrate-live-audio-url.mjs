import { neon } from '@neondatabase/serverless';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required');
}

const sql = neon(process.env.DATABASE_URL);

async function migrate() {
  console.log('Adding live_streams.source_audio_url column...');

  // Audio-only manifest for video-only live sources (YouTube lives expose no
  // muxed HLS variant). The pump opens it as a second ffmpeg input so the
  // broadcast carries audio — Facebook ingest drops audio-less connections.
  await sql`
    ALTER TABLE live_streams
      ADD COLUMN IF NOT EXISTS source_audio_url TEXT
  `;

  console.log('Done: live_streams.source_audio_url.');
}

migrate()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error('Migration failed:', error);
    process.exit(1);
  });
