import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Button } from './design/ui/button';
import { Modal } from './ui';

export function useDiscardChanges(changed: boolean, close: () => void) {
  const [confirm, setConfirm] = useState(false);
  const previous = useRef<HTMLElement | undefined>(undefined);
  const keepEditing = () => {
    setConfirm(false);
    requestAnimationFrame(() => {
      if (previous.current?.isConnected) previous.current.focus({ preventScroll: true });
    });
  };
  return {
    confirming: confirm,
    requestClose: () => {
      if (changed) {
        previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
        setConfirm(true);
      }
      else close();
    },
    confirmation: confirm && (
      <Modal title="放弃本次修改？" size="compact" onClose={keepEditing} footer={<>
        <Button variant="neutral" size="compact" data-autofocus onClick={keepEditing}>继续编辑</Button>
        <Button variant="stop" size="compact" onClick={() => { keepEditing(); close(); }}>放弃修改</Button>
      </>}>
        <p>当前配置尚未保存。</p>
      </Modal>
    ),
  };
}

/** 保持原编辑弹窗挂载，让取消放弃时恢复焦点、当前步骤和滚动位置。 */
export function DraftModal({ children, onClose, ...modal }: Omit<ComponentProps<typeof Modal>, 'children'> & {
  children: (props: { onClose: () => void; onDirtyChange: (changed: boolean) => void }) => ReactNode;
}) {
  const [changed, onDirtyChange] = useState(false);
  const { requestClose, confirmation } = useDiscardChanges(changed, onClose);
  return <>
    <Modal {...modal} onClose={requestClose} inactive={!!confirmation}>{children({ onClose: requestClose, onDirtyChange })}</Modal>
    {confirmation}
  </>;
}
