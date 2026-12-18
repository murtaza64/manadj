import { useEffect, useRef, useState } from 'react';
import './LibraryCloudSettings.css';
const EMPTY: LibraryCloudSummary = { connection: { enabled: false, phase: 'disabled', destination: null }, upload: { phase: 'idle', error: null } };
const messages: Record<string, string> = {
  cloud_disabled: 'Cloud connection is not enabled in this build.',
  cloud_review_expired: 'This review expired or the connection changed. Review a new snapshot before uploading.',
  cloud_signin_required: 'Connect your owner account first.',
  cloud_auth_rejected: 'Owner sign-in was not accepted. Your local data is unchanged.',
  cloud_managed_backend_required: 'Use the managed desktop app for a metadata review. Attach-only mode cannot prepare a snapshot.',
  cloud_snapshot_limit: 'This snapshot exceeds the reviewed limits. Nothing was shortened or uploaded.',
  cloud_frozen_source_invalid: 'Some metadata is outside the reviewed format. Nothing was silently dropped. Upload is paused.',
  cloud_prepare_failed: 'Could not prepare a safe metadata snapshot. Your library is unchanged.',
  cloud_upload_cancelled: 'Canceled locally. An incomplete cloud reservation may remain. No cloud data was deleted.',
  cloud_operation_cancelled: 'The operation was canceled.',
  cloud_delete_readback_failed: 'The deletion result could not be verified. Check the stored list again before assuming anything was deleted.',
  cloud_request_invalid: 'That cloud request was not in the reviewed format.',
};
export default function LibraryCloudSettings() {
  const bridge = window.manadjLibraryCloud;
  const [musicStatus, setMusicStatus] = useState("");
  const [state, setState] = useState<LibraryCloudSummary>(EMPTY);
  const [group, setGroup] = useState('');
  const [snapshots, setSnapshots] = useState<LibraryCloudSnapshot[] | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const mounted = useRef(true), operation = useRef(0);
  const connected = state.connection.phase === 'connected', enabled = !!bridge && state.connection.enabled;
  useEffect(() => {
    mounted.current = true;
    bridge?.state().then(result => { if (mounted.current && result.ok) setState(result.value); });
    return () => { mounted.current = false; operation.current++; void bridge?.cancel(); };
  }, [bridge]);
  useEffect(() => {
    if (!connected || !bridge?.snapshots) { setSnapshots(null); return; }
    const generation = operation.current;
    void bridge.snapshots().then(result => {
      if (mounted.current && generation === operation.current && result.ok) setSnapshots(result.value);
    });
  }, [bridge, connected]);
  useEffect(() => {
    if (!state.continuous?.running || !bridge) return;
    const timer = setInterval(() => { void bridge.state().then(result => { if (mounted.current && result.ok) setState(result.value); }); }, 1000);
    return () => clearInterval(timer);
  }, [bridge, state.continuous?.running]);
  async function act(action: () => Promise<LibraryCloudResult>) {
    const generation = ++operation.current; setBusy(true); setError(null);
    try {
      const result = await action();
      if (!mounted.current || generation !== operation.current) return;
      if (result.ok) setState(result.value);
      else { setError(messages[result.error] ?? 'Cloud operation failed. The reviewed local snapshot is kept for an explicit retry.');
        const latest = await bridge?.state(); if (latest?.ok && mounted.current && generation === operation.current) setState(latest.value); }
    } catch { if (mounted.current && generation === operation.current) setError('Desktop connection unavailable. Your local data is unchanged.'); }
    finally { if (mounted.current && generation === operation.current) setBusy(false); }
  }
  async function removeSnapshot(snapshotId: string) {
    const generation = ++operation.current; setBusy(true); setError(null); setNotice(null);
    try {
      const result = await bridge!.deleteSnapshot({ snapshotId });
      if (!mounted.current || generation !== operation.current) return;
      if (result.ok) { setSnapshots(result.value.snapshots); setNotice('Deleted and verified absent from the stored list.'); }
      else setError(messages[result.error] ?? 'Cloud deletion failed. Nothing else was changed.');
    } catch { if (mounted.current && generation === operation.current) setError('Desktop connection unavailable. No deletion state changed.'); }
    finally { if (mounted.current && generation === operation.current) { setBusy(false); setConfirming(null); } }
  }
  const review = state.upload, canUpload = enabled && connected && ['review', 'failed'].includes(review.phase) && !!review.reviewID && !!review.reviewedSha256;
  return <>
    {bridge?.publishMusic && <section className="settings-fields">
      <h2>Cloud sync · iPhone</h2>
      <p>Publish the active library, including audio, playlists, tags, grids and cues, to your private owner account. This updates the owner catalog only. Shared copies stay unchanged.</p>
      <p>Sign in with your owner email. Then open Bring your library on iPhone and choose Sync my cloud library.</p>
      <button className="btn btn-primary" disabled={busy} onClick={async () => {
        setBusy(true); setMusicStatus('Sign in to sync. Keep manaDJ open while tracks are checked.');
        try {
          const result = await bridge.publishMusic!();
          setMusicStatus(result.ok ? `Published ${result.value.tracks} tracks · ${result.value.uploaded} new audio files.` :
            result.error === 'cloud_snapshot_limit' ? 'Sync supports up to 40 new files per update and 95 MiB per file.' :
            messages[result.error] ?? 'Sync failed. Check the connection and try again.');
        } catch { setMusicStatus('Desktop connection unavailable.'); }
        finally { setBusy(false); }
      }}>Sync to my iPhone</button>
      {busy && musicStatus && <button onClick={() => void bridge.cancel()}>Cancel sync</button>}
      <p role="status">{musicStatus}</p>
    </section>}
    {(!bridge?.publishMusic || enabled) && <>
    <div className="settings-section-heading"><div><h2>Private metadata snapshots</h2>
      <p>Library metadata and local mixing history. No audio or stems. Not playback or sync.</p></div></div>
    <div className="settings-fields">
      {!enabled ? <p role="status" className="settings-hint">Under construction. Cloud uploads are disabled in this build. Your library stays on this device.</p> : <>
        <p className="settings-hint library-cloud-destination">Owner-only destination: {state.connection.destination}. Metered storage, not a fixed-price plan.</p>
        <div className="library-cloud-actions">
          {!connected ? <>
            <button className="btn btn-secondary" disabled={busy} onClick={() => void act(() => bridge!.connect())}>Connect owner account</button>
            <button className="btn btn-secondary" disabled={busy} onClick={() => void act(() => bridge!.resume())}>Resume saved connection</button>
          </> : <>
            <button className="btn btn-secondary" disabled={busy} onClick={() => void act(() => bridge!.review())}>Review snapshot</button>
            <button className="btn btn-secondary" disabled={busy} onClick={() => void act(() => bridge!.disconnect())}>Disconnect locally</button>
          </>}
        </div>
      </>}
      {bridge?.continuousStart && <section aria-label="Continuous own-device test" className="library-cloud-review">
        <h3>Continuous own-device test</h3>
        <p>Selected pinned group only. Foreground four-hour test, 30-second cycles. No cloud audio or remote session replay. Pending changes stay durable when stopped.</p>
        {!state.continuous?.enabled ? <p>Test activation is disabled in this build.</p> : <>
          <div className="library-cloud-actions"><label>Locally provisioned group UUID <input value={group} onChange={event => setGroup(event.target.value)} disabled={state.continuous.running || busy} /></label>
          <button className="btn btn-secondary" disabled={busy || !connected || !group || state.continuous.running} onClick={() => void act(() => bridge.continuousStart!(group))}>Start continuous test</button>
          <button className="btn btn-secondary" disabled={busy || !state.continuous.running} onClick={() => void act(() => bridge.continuousStop!())}>Stop continuous test</button></div>
          <p role="status">{state.continuous.running ? 'Running' : 'Stopped'} · sent {state.continuous.sent}, received {state.continuous.received}, requests {state.continuous.requests}/1800{state.continuous.error ? ' · paused or retrying' : ''}</p>
        </>}
      </section>}
      {connected && snapshots !== null && <section aria-label="Stored cloud snapshots" className="library-cloud-review">
        <div><strong>Stored cloud snapshots</strong>
          {snapshots.length === 0 ? <p>None stored.</p> : <ul>{snapshots.map(snapshot => <li key={snapshot.snapshotId}>
            {snapshot.state} · {snapshot.bytes.toLocaleString()} bytes · {snapshot.parts} parts · {new Date(snapshot.createdAt).toLocaleString()}
            {confirming === snapshot.snapshotId ? <>
              {' '}Delete permanently? This cannot be undone.
              <button className="btn btn-secondary" disabled={busy} onClick={() => void removeSnapshot(snapshot.snapshotId)}>Confirm delete</button>
              <button className="btn btn-secondary" disabled={busy} onClick={() => setConfirming(null)}>Keep</button>
            </> : <>{' '}<button className="btn btn-secondary" disabled={busy || snapshot.state === 'deleting'} onClick={() => { setNotice(null); setConfirming(snapshot.snapshotId); }}>Delete</button></>}
          </li>)}</ul>}
          <p className="settings-hint">Snapshots stay until you delete them here. Deletion is verified by readback. App quotas are not a billing cap. Your SSD backup stays separate.</p>
        </div>
      </section>}
      {notice && <p role="status" className="settings-hint">{notice}</p>}
      {review.snapshotId && <section aria-label="Reviewed metadata snapshot" className="library-cloud-review">
        <div><strong>{review.phase === 'verified' ? 'Uploaded and read back' : 'Frozen metadata review'}</strong>
          <p>{review.destination}</p><p>{review.bytes?.toLocaleString()} bytes · {review.partCount} parts</p>
          <p>Snapshot {review.snapshotId}</p>
          <ul>{Object.entries(review.rowCounts ?? {}).map(([table, count]) => <li key={table}>{table}: {count.toLocaleString()} rows</li>)}</ul>
          <details><summary>What stays out</summary><ul>{review.omissions?.map((text, i) => <li key={i}>{text}</li>)}</ul></details>
          <p className="settings-hint">Manual upload only. App quotas are not a billing cap. Your SSD backup stays separate.</p>
          {review.phase === 'verified' && <p role="status">Receipt and every downloaded part matched the reviewed hashes. Local files were not changed.</p>}
        </div>
        {canUpload && <button className="btn btn-primary" disabled={busy} onClick={() => void act(() => bridge!.upload({ reviewID: review.reviewID!, reviewedSha256: review.reviewedSha256! }))}>
          {review.phase === 'failed' ? 'Retry reviewed upload' : 'Upload reviewed snapshot'}</button>}
      </section>}
      {busy && <div role="status"><p>{review.phase === 'review' || review.phase === 'failed' ? 'Uploading and checking the reviewed snapshot...' : 'Working...'}</p>
        <button className="btn btn-secondary" onClick={() => void act(() => bridge!.cancel())}>Cancel</button></div>}
      {error && <p role="alert" className="settings-hint">{error}</p>}
    </div>
    </>}
  </>;
}
