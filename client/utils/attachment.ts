/** 附件项：图片或视频 */
export interface AttachmentItem {
  uri: string;
  type: 'image' | 'video';
}

/** 将记录中的图片与视频合并为附件列表（图片在前，视频在后） */
export function buildAttachments(images: string[] = [], videos: string[] = []): AttachmentItem[] {
  const list: AttachmentItem[] = [];
  for (const uri of images) {
    if (uri) list.push({ uri, type: 'image' });
  }
  for (const uri of videos) {
    if (uri) list.push({ uri, type: 'video' });
  }
  return list;
}

/** 附件在合并列表中的下标：第 imageIndex 张图片之后是第 videoIndex 个视频 */
export function attachmentIndex(images: string[] = [], videoIndex = 0): number {
  const imageCount = images.filter(Boolean).length;
  return imageCount + Math.max(0, videoIndex);
}
