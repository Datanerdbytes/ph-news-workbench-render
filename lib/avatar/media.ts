import { assertStagedBlob, isManagedStagedUrl } from "@/lib/storage";

const COMPOSITE_PATH = "/compose/avatars";

export function isAvatarCompositeUrl(avatarJobId: string, url: string): boolean {
  try {
    // local-staged:// URLs carry no authority: the URL parser treats the
    // key's first segment ("compose") as a hostname and drops it from the
    // pathname, so rebuild the path from the key instead.
    const pathname = url.startsWith("local-staged://")
      ? decodeURIComponent(`/${url.slice("local-staged://".length)}`)
      : decodeURIComponent(new URL(url).pathname);
    return pathname.includes(`${COMPOSITE_PATH}/${avatarJobId}/`);
  } catch {
    return false;
  }
}

export async function assertAvatarCompositeUrl(
  avatarJobId: string,
  url: string,
): Promise<void> {
  if (!isAvatarCompositeUrl(avatarJobId, url) || !isManagedStagedUrl(url)) {
    throw new Error("The avatar overlay is not a staged workbench video.");
  }
  await assertStagedBlob(url);
}
