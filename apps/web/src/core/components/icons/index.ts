import { setIconRegistry } from '@/core/components/AppIcon';
import { SelliumIcon } from './sellium';
import { ArconteIcon } from './arconte';
import { RevioIcon } from './revio';

setIconRegistry({
  chat_bubble: SelliumIcon,
  arconte: ArconteIcon,
  revio: RevioIcon,
});
