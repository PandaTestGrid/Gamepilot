import { useEffect, useState } from 'react';
import { DEFAULT_NAV_PROCESSING, previewNavMap } from '@/lib/rpc/nav';
import { messageOf } from '@/lib/errors';
import { WalkabilityEditor, type WalkabilityEditorProps } from './walkability-editor';

type Props = Omit<WalkabilityEditorProps, 'originalImage'> & { readonly originalImage?: string | null };

/** Standalone mode fetches raw pixels; embedded mode reuses its host's source and camera. */
export function WalkabilityWorkspace({ originalImage, ...props }: Props) {
  const [source, setSource] = useState<{ id: string; image: string } | null>(null);
  const [error, setError] = useState('');
  const useHostSource = originalImage !== undefined || props.embedded === true;
  useEffect(() => {
    if (useHostSource) return;
    let active = true;
    void previewNavMap(props.mapId, DEFAULT_NAV_PROCESSING).then(result => {
      if (active) { setSource({ id: props.mapId, image: result.preview }); setError(''); }
    }).catch(cause => { if (active) setError(messageOf(cause)); });
    return () => { active = false; };
  }, [props.mapId, useHostSource]);
  return <div className={props.embedded ? 'contents' : 'flex min-h-0 min-w-0 flex-1 flex-col'}>
    {!useHostSource && error ? <p role="alert" className="p-2 text-badge text-failed">{error}</p> : null}
    <WalkabilityEditor {...props} originalImage={useHostSource ? originalImage ?? null : source?.id === props.mapId ? source.image : null} />
  </div>;
}
