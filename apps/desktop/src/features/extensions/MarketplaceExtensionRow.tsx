import { ExtensionGlyph } from './ExtensionGlyph';
import type { RegistryExtension } from '@/lib/rpc/extensions';

export function MarketplaceExtensionRow({
  item,
  busy,
  onInstall,
}: {
  item: RegistryExtension;
  busy: boolean;
  onInstall: () => void;
}) {
  return (
    <li className="extm-row">
      <ExtensionGlyph id={item.id} name={item.name} />
      <div className="extm-row-main">
        <div className="extm-row-head">
          <span className="extm-row-name" title={item.name}>
            {item.name}
          </span>
          <span className="extm-row-version">{item.version}</span>
        </div>
        {item.description ? (
          <div className="extm-row-description" title={item.description}>
            {item.description}
          </div>
        ) : null}
        <div className="extm-row-foot">
          <span className="extm-row-publisher" title={item.id}>
            {item.publisher ?? 'GamePilot'}
          </span>
          <button type="button" className="extm-btn extm-btn-primary" disabled={busy} onClick={onInstall}>
            安装
          </button>
        </div>
      </div>
    </li>
  );
}
