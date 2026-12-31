import { type BinaryInput, ToolkitError } from '@leviro/toolkit-core';
import type { BoundedImage, OpenImageOptions } from '@leviro/toolkit-image/node-sharp';

export async function openDefaultSharpImage(
  _input: BinaryInput,
  _options: OpenImageOptions,
): Promise<BoundedImage> {
  throw new ToolkitError(
    'ENGINE_MISSING',
    'Image resizing or format conversion requires an image engine: inject options.engine in browser environments.',
  );
}
