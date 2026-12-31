import { BottomSheet } from '../../shared/BottomSheet';
import { BannersPanel } from '../banners/BannersPanel';

/** Home's in-place banner editor: the same screen as Admin → Banner & Texts. */
export function BannerEditSheet({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} title="Banners">
      {isOpen && <BannersPanel inSheet />}
    </BottomSheet>
  );
}
