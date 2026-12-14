import { useContext } from 'react';
import { FolderOpen } from 'lucide-react';
import { Button } from './design/ui/button';
import type { ImageSource } from './images';
import type { DesktopAPI } from './platform';
import { ToastContext } from './Toast';
import { imageErrorMessage } from './use-image-jobs';

export function OpenImageDirectoryButton({ api, source }: { api: DesktopAPI; source: ImageSource }) {
  const notify = useContext(ToastContext);
  return <Button variant="neutral" size="compact" onClick={() => {
    void api.openImagePackageDirectory(source).catch((error) => notify('error', '无法打开所在目录', imageErrorMessage(error)));
  }}><FolderOpen size={14} />打开所在目录</Button>;
}
