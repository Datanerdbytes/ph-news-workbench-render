import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/notifications', () => ({
  notifyPublishAttemptFailure: vi.fn(),
}));
vi.mock('@/lib/session', () => ({
  requireWorkspace: vi.fn(),
  unauthorized: () =>
    new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
}));

import { notifyPublishAttemptFailure } from '@/lib/notifications';
import { requireWorkspace } from '@/lib/session';
import { POST } from './route';

const access = {
  user: {
    id: 'user_1',
    createdAt: new Date(),
    updatedAt: new Date(),
    email: 'user@example.com',
    emailVerified: true,
    name: 'Test User',
  },
  workspace: {
    id: 'workspace_1',
    name: 'Test Workspace',
    role: 'owner',
    ownerId: 'user_1',
    aiModel: null,
    ttsProvider: 'azure' as const,
    assemblyAiKeyConfigured: false,
    assemblyAiVoiceIds: [],
    elevenLabsKeyConfigured: false,
    elevenLabsVoiceIds: [],
    transcriptApiKeyConfigured: false,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireWorkspace).mockResolvedValue(access);
});

describe('POST /api/reels/failure', () => {
  it('records client-side rendering failures for the activity feed', async () => {
    const request = new Request('http://localhost/api/reels/failure', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        stage: 'rendering',
        detail: 'Rendering failed at 42%: The video stopped playing during the bake.',
      }),
    });

    const response = await POST(request);

    expect(response.status).toBe(200);
    expect(notifyPublishAttemptFailure).toHaveBeenCalledWith({
      workspaceId: 'workspace_1',
      kind: 'reel',
      reason:
        'Rendering failed at 42%: The video stopped playing during the bake.',
    });
  });

  it('rejects invalid stages and empty details', async () => {
    const response = await POST(
      new Request('http://localhost/api/reels/failure', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stage: 'database', detail: '' }),
      }),
    );

    expect(response.status).toBe(400);
    expect(notifyPublishAttemptFailure).not.toHaveBeenCalled();
  });

  it('requires a workspace session', async () => {
    vi.mocked(requireWorkspace).mockResolvedValueOnce(null);

    const response = await POST(
      new Request('http://localhost/api/reels/failure', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stage: 'rendering', detail: 'Failed.' }),
      }),
    );

    expect(response.status).toBe(401);
    expect(notifyPublishAttemptFailure).not.toHaveBeenCalled();
  });
});
