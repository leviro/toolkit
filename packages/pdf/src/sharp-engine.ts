import type { BinaryInput } from '@leviro/toolkit-core';
import type { BoundedImage, OpenImageOptions } from '@leviro/toolkit-image/node-sharp';

export async function openDefaultSharpImage(
  input: BinaryInput,
  options: OpenImageOptions,
): Promise<BoundedImage> {
  const { openImage } = await import('@leviro/toolkit-image/node-sharp');
  return openImage(input, options);
}
