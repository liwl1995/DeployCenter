import { memo } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
/** 远端更新说明只展示内容，链接转为文字，不加载 HTML 或远端图片。 */
function ReleaseNotes({ notes }: { notes: string }) {
  return (
    <div className="update-notes" aria-label="更新说明">
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ children }) => <span>{children}</span>,
          img: ({ alt }) => <span className="muted">{alt || '图片已省略'}</span>,
        }}
      >
        {notes || '该版本未提供更新说明。'}
      </Markdown>
    </div>
  );
}

// 下载进度持续刷新时，不重复解析相同的远程 Markdown。
export const UpdateNotes = memo(ReleaseNotes);
