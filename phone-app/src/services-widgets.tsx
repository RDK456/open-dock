import { useContext, useEffect, useState } from 'react';
import { Alert, Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Polyline } from 'react-native-svg';
import { Pressable } from './motion';
import { haptic } from './prefs';
import { useStyles, useTheme, type Colors } from './theme';
import { useInnerFill } from './widget-fill';
import { fade } from './wallpaper';
import { getJson, makeStyles as makeInfoStyles, openLink, Options, Shell, Status, usePage, useRemote, useScale } from './info-widgets';
import { clearNotes, sendServiceAction, useNotes, useService, type ServiceData } from './services-feed';
import { ago, clock, coins, currencies, markets, rates, story, type Rate } from './web-feeds';
import { own } from './translate';

// Info tiles for group C: the internet (Hacker News, exchange rates, crypto, read here) and the PC's services (the PC
// reads them with keys that stay there and sends what the tile shows). Buttons act only with the tile's "Allow
// control" on, which the PC checks again.

const useControl = () => useContext(Options).control === true;
const useStyle = (fallback: string) => useContext(Options).style ?? fallback;

/** Re-renders every `every` ms, for countdowns and timers. */
function useNow(every = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), every); return () => clearInterval(id); }, [every]);
  return now;
}

function Message({ text }: { text: string }) {
  const styles = useStyles(makeStyles);
  return <View style={styles.center}><Text style={styles.muted}>{text}</Text></View>;
}

/** A small button; it only acts (and only looks pressable) when the tile allows control. */
function Button({ label, onPress, active, tone }: { label: string; onPress: () => void; active?: boolean; tone?: string }) {
  const styles = useStyles(makeStyles);
  const fill = useInnerFill();
  const { colors } = useTheme();
  const control = useControl();
  return <Pressable disabled={!control} style={[styles.button, fill, active && { backgroundColor: fade(tone ?? colors.accent, 0.22) }, !control && styles.off]} onPress={() => { haptic.select(); onPress(); }} accessibilityRole="button" accessibilityState={{ selected: !!active, disabled: !control }}>
    <Text style={[styles.buttonText, active && { color: tone ?? colors.accent }]} numberOfLines={1}>{label}</Text>
  </Pressable>;
}

function Row({ title, detail, right, dot, onPress }: { title: string; detail?: string | null; right?: React.ReactNode; dot?: string; onPress?: () => void }) {
  const styles = useStyles(makeStyles);
  const body = <>
    {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
    <View style={styles.grow}>
      <Text style={styles.rowTitle} numberOfLines={1}>{title}</Text>
      {detail ? <Text style={styles.faint} numberOfLines={1}>{detail}</Text> : null}
    </View>
    {right}
  </>;
  return onPress ? <Pressable style={styles.row} onPress={() => { haptic.select(); onPress(); }} accessibilityRole="button">{body}</Pressable> : <View style={styles.row}>{body}</View>;
}

const List = ({ children }: { children: React.ReactNode }) => <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false} nestedScrollEnabled>{children}</ScrollView>;

function Spark({ series, up }: { series: number[]; up: boolean }) {
  const { colors } = useTheme();
  if (series.length < 2) return null;
  const min = Math.min(...series), max = Math.max(...series), span = max - min || 1;
  const points = series.map((value, index) => `${(index / (series.length - 1)) * 60},${18 - ((value - min) / span) * 16}`).join(' ');
  return <Svg width={60} height={20}><Polyline points={points} fill="none" stroke={up ? colors.mint : colors.red} strokeWidth={1.5} /></Svg>;
}

function Bar({ value, tone }: { value: number; tone?: string }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  return <View style={styles.bar}><View style={[styles.barFill, { width: `${Math.max(0, Math.min(100, value))}%`, backgroundColor: tone ?? colors.accent }]} /></View>;
}

const number = (value: number) => (Number.isFinite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: value < 1 ? 6 : value < 100 ? 4 : 2 }) : '—');
const percent = (value?: number) => (value === undefined ? '—' : `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`);

/** When the PC hasn't sent anything for this face yet, or reported an error. */
function useServiceOr(face: string, title: string, setUp: string): [ServiceData | undefined, React.ReactNode] {
  const data = useService(face);
  if (!data) return [undefined, <Shell key="x" title={title}><Message text={`Turn on ${setUp} in Connections on the PC`} /></Shell>];
  if (typeof data.error === 'string' && data.connected !== true && !data.items && !data.entities?.length && !data.printers && !data.containers?.length) return [undefined, <Shell key="x" title={title}><Message text={data.error} /></Shell>];
  return [data, null];
}

// --- The internet -------------------------------------------------------------------------------------------

function HackerNews({ on }: { on: boolean }) {
  const compact = useStyle('list') === 'compact';
  const { data, error, retry } = useRemote(async () => {
    const ids = ((await getJson('https://hacker-news.firebaseio.com/v0/topstories.json')) as unknown as number[]).slice(0, 15);
    const items = await Promise.all(ids.map((id) => getJson(`https://hacker-news.firebaseio.com/v0/item/${id}.json`).catch(() => null)));
    return items.map(story).filter((item): item is NonNullable<typeof item> => !!item);
  }, 'hn', 15 * 60_000, on);
  return <Shell title="Hacker News">{!data ? <Status error={error} retry={retry} /> : <List>
    {data.map((item, index) => <Row key={`${index}-${item.title}`} title={`${index + 1}. ${item.title}`} detail={compact ? null : `▲ ${item.score} · ${item.comments} comments · ${item.host}`} onPress={() => openLink(item.url ?? 'https://news.ycombinator.com')} />)}
  </List>}</Shell>;
}

function RateList({ list, title, sub }: { list: Rate[]; title: string; sub: string }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const scale = useScale();
  const tiles = useStyle('list') === 'tiles';
  return <Shell title={title}>
    <Text style={styles.faint}>{sub}</Text>
    {tiles ? <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.tiles} nestedScrollEnabled>{list.map((rate) => <View key={rate.symbol} style={[styles.tile, { backgroundColor: fade((rate.change ?? 0) >= 0 ? colors.mint : colors.red, 0.14) }]}>
      <Text style={styles.rowTitle}>{rate.symbol}</Text>
      <Text style={[styles.value, { fontSize: Math.round(16 * scale) }]} numberOfLines={1}>{number(rate.value)}</Text>
      <Text style={[styles.faint, { color: (rate.change ?? 0) >= 0 ? colors.mint : colors.red }]}>{percent(rate.change)}</Text>
    </View>)}</ScrollView>
      : <List>{list.map((rate) => <Row key={rate.symbol} title={rate.symbol} right={<>
        <Spark series={rate.series} up={(rate.series[rate.series.length - 1] ?? 0) >= (rate.series[0] ?? 0)} />
        <Text style={styles.value}>{number(rate.value)}</Text>
        <Text style={[styles.change, { color: (rate.change ?? 0) >= 0 ? colors.mint : colors.red }]}>{percent(rate.change)}</Text>
      </>} />)}</List>}
  </Shell>;
}

function Exchange({ on }: { on: boolean }) {
  const options = useContext(Options);
  const base = /^[A-Za-z]{3}$/.test(options.target?.trim() ?? '') ? options.target!.trim().toUpperCase() : 'EUR';
  const symbols = currencies(options.symbols, base);
  const { data, error, retry } = useRemote(async () => {
    const from = new Date(Date.now() - 31 * 86_400_000).toISOString().slice(0, 10);
    const answer = rates(await getJson(`https://api.frankfurter.dev/v1/${from}..?base=${base}&symbols=${symbols.join(',')}`), symbols);
    if (!answer) throw new Error('rates');
    return answer;
  }, `${base}:${symbols}`, 60 * 60_000, on);
  if (!data) return <Shell title={`1 ${base}`}><Status error={error} retry={retry} hint="Rates unavailable" /></Shell>;
  return <RateList list={data.rates} title={`1 ${base}`} sub={`ECB · ${data.day}`} />;
}

function Crypto({ on }: { on: boolean }) {
  const options = useContext(Options);
  const currency = /^[A-Za-z]{3,4}$/.test(options.target?.trim() ?? '') ? options.target!.trim().toLowerCase() : 'usd';
  const ids = coins(options.symbols);
  const { data, error, retry } = useRemote(async () => {
    const list = markets(await getJson(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=${currency}&ids=${ids.join(',')}&sparkline=true&price_change_percentage=24h`));
    if (!list) throw new Error('prices');
    return list;
  }, `${currency}:${ids}`, 5 * 60_000, on);
  if (!data) return <Shell title="Crypto"><Status error={error} retry={retry} hint="Prices unavailable" /></Shell>;
  return <RateList list={data} title="Crypto" sub={`${currency.toUpperCase()} · 24 h · 7 d`} />;
}

// --- GitHub ---------------------------------------------------------------------------------------------------

function GitHub() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const style = useStyle('overview');
  const [data, fallback] = useServiceOr('github', 'GitHub', 'GitHub');
  if (!data) return fallback;
  const ciTone = (ci?: string) => (ci === 'SUCCESS' ? colors.mint : ci === 'FAILURE' || ci === 'ERROR' ? colors.red : ci ? colors.warnFill : colors.faint);
  if (style === 'workflows') {
    const repos = Object.values((data.workflowRepos ?? {}) as Record<string, ServiceData>);
    return <Shell title="Workflows">{data.status ? <Text style={styles.faint}>{data.status}</Text> : null}{!repos.length ? <Message text="List repositories (owner/name) in the tile's settings" /> : <List>
      {repos.map((repo) => <View key={repo.repo}>
        <Text style={styles.section}>{repo.repo}</Text>
        {repo.error ? <Text style={styles.faint}>{repo.error}</Text> : null}
        {(repo.runs ?? []).slice(0, 5).map((run: ServiceData) => <Row key={run.databaseId} title={run.displayTitle ?? run.workflowName} detail={`${run.workflowName} · ${run.headBranch ?? ''} · ${run.conclusion || run.status}`} dot={run.status !== 'completed' ? colors.warnFill : run.conclusion === 'success' ? colors.mint : colors.red} />)}
        <View style={styles.buttons}>{(repo.workflows ?? []).filter((flow: ServiceData) => flow.active && flow.file).map((flow: ServiceData) => <Button key={flow.file} label={`▶ ${flow.name}`} onPress={() => sendServiceAction('github', 'run', `${repo.repo}:${flow.file}`)} />)}</View>
      </View>)}
    </List>}</Shell>;
  }
  const list: ServiceData[] = style === 'reviews' ? data.reviews ?? [] : data.mine ?? [];
  return <Shell title={style === 'reviews' ? 'Review requests' : `GitHub${data.user ? ` · ${data.user}` : ''}`}>
    {style === 'overview' ? <Text style={styles.faint}>🔔 {data.notifications >= 50 ? '50+' : data.notifications ?? 0} · {(data.reviews ?? []).length} to review</Text> : null}
    {data.error ? <Text style={styles.faint}>{data.error}</Text> : null}
    {!list.length ? <Message text={style === 'reviews' ? 'Nothing waiting for your review' : 'No open pull requests'} /> : <List>{list.map((pr) => <Row key={`${pr.repo}#${pr.number}`} title={pr.title} detail={`${pr.repo} #${pr.number}${pr.author ? ` · ${pr.author}` : ''}${pr.draft ? ' · draft' : ''}${pr.review ? ` · ${String(pr.review).toLowerCase().replace('_', ' ')}` : ''}`} dot={style === 'reviews' ? colors.accent : ciTone(pr.ci)} />)}</List>}
  </Shell>;
}

function GitHubStars() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const scale = useScale();
  const big = useStyle('list') === 'big';
  const [data, fallback] = useServiceOr('github_stars', 'Stars', 'GitHub stars');
  if (!data) return fallback;
  const repos: ServiceData[] = data.repos ?? [];
  if (!repos.length) return <Shell title="Stars"><Message text="List repositories (owner/name) in the tile's settings" /></Shell>;
  const delta = (value?: number | null) => (value === null || value === undefined ? '' : `${value >= 0 ? '+' : ''}${value}`);
  const errorText = (error?: string) => ({ notFound: 'Not found or private', rateLimited: 'GitHub asks to wait', tooMany: 'Only 8 repositories are read' } as Record<string, string>)[error ?? ''] ?? (error ? 'Can’t reach GitHub' : '');
  if (big) {
    const repo = repos[0];
    return <Shell title={repo.repo}><View style={styles.center}>
      <Text style={[styles.big, { fontSize: Math.round(40 * scale) }]}>★ {repo.stars?.toLocaleString() ?? '—'}</Text>
      <Text style={[styles.change, { color: (repo.today ?? 0) >= 0 ? colors.mint : colors.red }]}>{delta(repo.today)} today{repo.week !== null && repo.week !== undefined ? ` · ${delta(repo.week)} in ${repo.weekDays} d` : ''}</Text>
      {repo.error ? <Text style={styles.faint}>{errorText(repo.error)}</Text> : null}
    </View></Shell>;
  }
  return <Shell title="Stars"><List>{repos.map((repo) => <Row key={repo.repo} title={repo.repo} detail={repo.error ? errorText(repo.error) : `${delta(repo.today) || '±0'} today${repo.week !== null && repo.week !== undefined ? ` · ${delta(repo.week)} week` : ''}`} right={<Text style={styles.value}>★ {repo.stars?.toLocaleString() ?? '—'}</Text>} />)}</List></Shell>;
}

// --- Dev servers and git ----------------------------------------------------------------------------------------

function Dev() {
  const [data, fallback] = useServiceOr('dev', 'Dev', 'Dev servers and git');
  if (!data) return <>{fallback}</>;
  const ports: ServiceData[] = data.ports ?? [];
  const repos: ServiceData[] = data.repos ?? [];
  const hold = (question: string, verb: string, action: string, id: string) => () => Alert.alert(question, undefined, [
    { text: 'Cancel', style: 'cancel' },
    { text: verb, style: 'destructive', onPress: () => sendServiceAction('dev', action, id) },
  ]);
  return <Shell title="Dev">
    {data.error ? <Message text={data.error} /> : null}
    {!ports.length && !repos.length ? <Message text="No dev servers running" /> : <List>
      {ports.map((item) => <Pressable key={`p${item.id}:${item.port}`} accessibilityRole="button" accessibilityHint="Hold to stop this server" onLongPress={hold(`Stop ${item.program} on port ${item.port}?`, 'Stop', 'kill', item.id)}>
        <Row title={`:${item.port}`} detail={`${item.program} · hold to stop`} />
      </Pressable>)}
      {repos.map((item) => <Pressable key={item.id} accessibilityRole="button" accessibilityHint="Hold to push" onLongPress={hold(`Push ${item.name} (${item.branch})?`, 'Push', 'push', item.id)}>
        <Row title={`${item.name} · ${item.branch}`} detail={`${item.ahead} to push · ${item.changed} changed · hold to push`} />
      </Pressable>)}
    </List>}
  </Shell>;
}

// --- Docker, Home Assistant, MQTT -------------------------------------------------------------------------------

function Docker() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const compact = useStyle('list') === 'compact';
  const control = useControl();
  const [data, fallback] = useServiceOr('docker', 'Docker', 'Docker');
  if (!data) return fallback;
  const list: ServiceData[] = data.containers ?? [];
  const running = list.filter((item) => item.state === 'running').length;
  return <Shell title={`Docker · ${running}/${list.length} running`}>
    {data.error ? <Text style={styles.faint}>{data.error}</Text> : null}
    {!list.length ? <Message text={data.available === false ? data.error ?? 'Docker isn’t running' : 'No containers'} /> : <List>{list.map((item) => <Row key={item.id} title={item.name}
      detail={compact ? null : [item.status, item.cpu !== null && item.cpu !== undefined ? `${Number(item.cpu).toFixed(1)}% CPU` : '', item.mem ?? ''].filter(Boolean).join(' · ')}
      dot={item.state === 'running' ? (item.health === 'unhealthy' ? colors.warnFill : colors.mint) : item.state === 'paused' ? colors.warnFill : colors.faint}
      right={control ? <View style={styles.buttons}>
        <Button label={item.state === 'running' ? 'Stop' : 'Start'} onPress={() => sendServiceAction('docker', item.state === 'running' ? 'stop' : 'start', item.id)} />
        {item.state === 'running' && !compact ? <Button label="↻" onPress={() => sendServiceAction('docker', 'restart', item.id)} /> : null}
      </View> : null} />)}</List>}
  </Shell>;
}

function HomeAssistant() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const control = useControl();
  const tiles = useStyle('list') === 'tiles';
  const [data, fallback] = useServiceOr('home_assistant', 'Home', 'Home Assistant');
  if (!data) return fallback;
  const list: ServiceData[] = data.entities ?? [];
  if (!list.length) return <Shell title="Home"><Message text={data.error ?? 'List entity ids (light.desk) in the tile’s settings'} /></Shell>;
  const on = (item: ServiceData) => ['on', 'open', 'unlocked', 'playing', 'cleaning', 'home'].includes(item.state);
  const toggle = (item: ServiceData) => (item.switchable && control ? () => sendServiceAction('home_assistant', 'toggle', item.id) : undefined);
  const value = (item: ServiceData) => `${item.state}${item.unit ? ` ${item.unit}` : ''}`;
  return <Shell title="Home">
    {data.error ? <Text style={styles.faint}>{data.error}</Text> : null}
    {tiles ? <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.tiles} nestedScrollEnabled>{list.map((item) => {
      const press = toggle(item);
      const body = <><Text style={styles.faint} numberOfLines={1}>{item.name}</Text><Text style={[styles.value, on(item) && { color: colors.accent }]} numberOfLines={1}>{value(item)}</Text></>;
      return press ? <Pressable key={item.id} style={[styles.tile, { backgroundColor: on(item) ? fade(colors.accent, 0.18) : colors.bg }]} onPress={() => { haptic.select(); press(); }} accessibilityRole="switch" accessibilityState={{ checked: on(item) }}>{body}</Pressable>
        : <View key={item.id} style={[styles.tile, { backgroundColor: colors.bg }]}>{body}</View>;
    })}</ScrollView>
      : <List>{list.map((item) => <Row key={item.id} title={item.name} dot={item.switchable ? (on(item) ? colors.accent : colors.faint) : undefined} right={<Text style={[styles.value, on(item) && { color: colors.accent }]}>{value(item)}</Text>} onPress={toggle(item)} />)}</List>}
  </Shell>;
}

function Mqtt() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const now = useNow(30_000);
  const tiles = useStyle('list') === 'tiles';
  const [data, fallback] = useServiceOr('mqtt', 'MQTT', 'MQTT');
  if (!data) return fallback;
  const values: ServiceData[] = data.values ?? [];
  const actions: ServiceData[] = data.actions ?? [];
  const show = (value: unknown) => (value === null || value === undefined ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value)).slice(0, 80);
  return <Shell title="MQTT">
    <Text style={[styles.faint, data.state !== 'connected' && { color: colors.warn }]}>{data.state === 'connected' ? 'Connected' : data.state === 'connecting' ? 'Connecting…' : data.state === 'auth' ? 'The broker refused the login' : 'Can’t reach the broker'}</Text>
    <List>
      <View style={tiles ? styles.tiles : undefined}>{values.map((item) => tiles
        ? <View key={item.key} style={[styles.tile, { backgroundColor: colors.bg }]}><Text style={styles.faint} numberOfLines={1}>{own(item.title)}</Text><Text style={styles.value} numberOfLines={1}>{show(item.value)} {item.unit}</Text></View>
        : <Row key={item.key} title={item.title} detail={item.at ? ago(item.at, now) : 'No data yet'} right={<Text style={styles.value}>{show(item.value)} {item.unit}</Text>} />)}</View>
      <View style={styles.buttons}>{actions.map((action) => action.kind === 'slider'
        ? [0, 0.25, 0.5, 0.75, 1].map((share) => { const value = Math.round(action.min + (action.max - action.min) * share); return <Button key={`${action.id}-${share}`} label={`${action.name} ${value}`} onPress={() => sendServiceAction('mqtt', 'publish', action.id, value)} />; })
        : <Button key={action.id} label={action.name} active={action.kind === 'toggle' && action.on === true} onPress={() => sendServiceAction('mqtt', 'publish', action.id)} />)}</View>
    </List>
  </Shell>;
}

// --- Printers ---------------------------------------------------------------------------------------------------

type Job = { status?: string; percent?: number; left?: number; layer?: number; layers?: number; file?: string; message?: string; nozzle?: number; nozzleTarget?: number; bed?: number; bedTarget?: number; chamber?: number; tools?: ServiceData[] };

function PrinterCard({ name, state, job, compact, now }: { name: string; state: string; job?: Job; compact: boolean; now: number }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const status = (job?.status ?? state).toLowerCase();
  const printing = ['printing', 'running', 'paused', 'pause', 'prepare'].includes(status);
  const tone = status.includes('error') || status === 'failed' || status === 'shutdown' ? colors.red : status.startsWith('pause') ? colors.warnFill : printing ? colors.accent : colors.faint;
  const temp = (now?: number, target?: number) => (now === undefined || now === null ? null : `${Math.round(now)}°${target ? `/${Math.round(target)}°` : ''}`);
  const temps = [temp(job?.nozzle, job?.nozzleTarget) && `Nozzle ${temp(job?.nozzle, job?.nozzleTarget)}`, temp(job?.bed, job?.bedTarget) && `Bed ${temp(job?.bed, job?.bedTarget)}`, job?.chamber ? `Chamber ${Math.round(job.chamber)}°` : null].filter(Boolean).join(' · ');
  const finish = job?.left !== undefined ? new Date(now + job.left * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
  if (compact) return <Row title={name} dot={tone} detail={printing ? `${job?.percent ?? 0}% · ${job?.left !== undefined ? `${clock(job.left)} left` : ''}` : state === 'connected' ? status : state} />;
  return <View style={styles.card}>
    <View style={styles.cardHead}><View style={[styles.dot, { backgroundColor: tone }]} /><Text style={styles.rowTitle} numberOfLines={1}>{name}</Text><Text style={styles.faint}>{state === 'connected' ? status : state}</Text></View>
    {job?.file ? <Text style={styles.faint} numberOfLines={1}>{job.file}</Text> : null}
    {printing ? <>
      <Bar value={job?.percent ?? 0} tone={tone} />
      <Text style={styles.value}>{job?.percent ?? 0}%{job?.left !== undefined ? ` · ${clock(job.left)} left · done ${finish}` : ''}{job?.layer !== undefined && job?.layers ? ` · layer ${job.layer}/${job.layers}` : ''}</Text>
    </> : null}
    {job?.message ? <Text style={[styles.faint, { color: colors.red }]} numberOfLines={2}>{job.message}</Text> : null}
    {temps ? <Text style={styles.faint}>{temps}</Text> : null}
    {job?.tools && job.tools.length > 1 ? <View style={styles.buttons}>{job.tools.map((tool) => <Text key={tool.index} style={[styles.chip, tool.active && { color: colors.accent }]}>T{tool.index} {Math.round(tool.temp)}°{tool.material ? ` ${tool.material}` : ''}</Text>)}</View> : null}
  </View>;
}

function Printers({ face }: { face: 'klipper' | 'bambu' }) {
  const now = useNow();
  const compact = useStyle('card') === 'compact';
  const title = face === 'klipper' ? 'Klipper' : 'Bambu Lab';
  const [data, fallback] = useServiceOr(face, title, face === 'klipper' ? 'Klipper printers' : 'Bambu Lab printers');
  if (!data) return fallback;
  const printers: ServiceData[] = data.printers ?? [];
  if (!printers.length) return <Shell title={title}><Message text="Add a printer in Connections on the PC" /></Shell>;
  return <Shell title={title}><List>{printers.map((printer) => {
    const raw = printer.job ?? {};
    // The PC sends the time left when it read it; the phone counts down from there.
    const left = face === 'klipper'
      ? (raw.remainingSec !== null && raw.remainingSec !== undefined ? Math.max(0, raw.remainingSec - (now - (raw.remainingAt ?? now)) / 1000) : undefined)
      : (raw.remainingMin !== null && raw.remainingMin !== undefined ? Math.max(0, raw.remainingMin * 60 - (raw.status === 'RUNNING' ? (now - (raw.remainingAt ?? now)) / 1000 : 0)) : undefined);
    const job: Job = { ...raw, left, file: raw.file ?? undefined };
    return <PrinterCard key={printer.name} name={printer.name} state={printer.error ? `${printer.error}` : printer.state} job={printer.job ? job : undefined} compact={compact} now={now} />;
  })}</List></Shell>;
}

// --- OBS ----------------------------------------------------------------------------------------------------------

function Obs() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const style = useStyle('overview');
  const now = useNow();
  const [data, fallback] = useServiceOr('obs', 'OBS', 'OBS');
  // When this update arrived, so the record/stream timers keep counting between updates.
  const [mark, setMark] = useState({ data, at: now });
  if (mark.data !== data) setMark({ data, at: now });
  const seen = mark.at;
  if (!data) return fallback;
  if (data.connected !== true) return <Shell title="OBS"><Message text={({ notRunning: 'OBS isn’t running, or its WebSocket server is off', password: 'OBS refused the WebSocket password' } as Record<string, string>)[data.error] ?? 'Can’t reach OBS'} /></Shell>;
  const act = (action: string, id?: string, value?: number) => sendServiceAction('obs', action, id, value);
  const since = (ms: number, live: boolean) => clock((ms + (live ? now - seen : 0)) / 1000);
  if (style === 'scenes') return <Shell title="Scenes"><ScrollView style={{ flex: 1 }} contentContainerStyle={styles.buttons} nestedScrollEnabled>{(data.scenes ?? []).map((scene: string) => <Button key={scene} label={scene} active={scene === data.scene} tone={colors.red} onPress={() => act('scene', scene)} />)}</ScrollView></Shell>;
  if (style === 'sources') return <Shell title={data.scene ?? 'Sources'}><List>{(data.sources ?? []).map((source: ServiceData) => <Row key={source.id} title={source.name} dot={source.enabled ? colors.mint : colors.faint} right={<Button label={source.enabled ? 'Hide' : 'Show'} onPress={() => act('source', String(source.id))} />} />)}</List></Shell>;
  if (style === 'mixer') return <Shell title="Mixer"><List>{(data.inputs ?? []).map((input: ServiceData) => <View key={input.id} style={styles.mixer}>
    <Row title={input.id} right={<Button label={input.muted ? 'Muted' : 'Mute'} active={input.muted} tone={colors.red} onPress={() => act('mute', input.id)} />} />
    {input.volume !== null && input.volume !== undefined ? <View style={styles.cardHead}>
      <Button label="−" onPress={() => act('volume', input.id, Math.max(0, input.volume - 10))} />
      <View style={styles.grow}><Bar value={input.volume} tone={input.muted ? colors.faint : colors.mint} /></View>
      <Button label="+" onPress={() => act('volume', input.id, Math.min(100, input.volume + 10))} />
    </View> : null}
  </View>)}</List></Shell>;
  if (style === 'controls') return <Shell title="OBS"><List>
    <View style={styles.buttons}>
      {data.replayAvailable ? <><Button label={data.replayActive ? 'Replay on' : 'Replay off'} active={data.replayActive} onPress={() => act('replay')} /><Button label="Save replay" onPress={() => act('save-replay')} /></> : null}
      {data.cameraAvailable ? <Button label="Virtual camera" active={data.camera} onPress={() => act('camera')} /> : null}
      {data.studioMode ? <Button label="Transition" onPress={() => act('studio-transition')} /> : null}
    </View>
    <Text style={styles.section}>Transition{data.duration ? ` · ${data.duration} ms` : ''}</Text>
    <View style={styles.buttons}>{(data.transitions ?? []).map((name: string) => <Button key={name} label={name} active={name === data.transition} onPress={() => act('transition', name)} />)}</View>
    {data.duration ? <View style={styles.buttons}>{[150, 300, 500, 1000].map((ms) => <Button key={ms} label={`${ms} ms`} active={ms === data.duration} onPress={() => act('duration', undefined, ms)} />)}</View> : null}
  </List></Shell>;
  return <Shell title={data.scene ? `OBS · ${data.scene}` : 'OBS'}><View style={styles.center}>
    <View style={styles.buttons}>
      <Button label={data.streaming ? `LIVE ${since(data.streamMs, true)}` : 'Go live'} active={data.streaming} tone={colors.red} onPress={() => act('stream')} />
      <Button label={data.recording ? `${data.recordPaused ? 'Paused' : 'REC'} ${since(data.recordMs, !data.recordPaused)}` : 'Record'} active={data.recording} tone={colors.red} onPress={() => act('record')} />
      {data.recording ? <Button label={data.recordPaused ? 'Resume' : 'Pause'} onPress={() => act('pause')} /> : null}
    </View>
  </View></Shell>;
}

// --- Steam ----------------------------------------------------------------------------------------------------------

const STEAM_STATES = ['Offline', 'Online', 'Busy', 'Away', 'Snooze', 'Looking to trade', 'Looking to play'];

function Avatar({ uri }: { uri?: string | null }) {
  const styles = useStyles(makeStyles);
  return uri && /^https:\/\//.test(uri) ? <Image source={{ uri }} style={styles.avatar} /> : <View style={[styles.avatar, styles.avatarEmpty]} />;
}

function Steam() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const now = useNow(60_000);
  const style = useStyle('friends');
  const [data, fallback] = useServiceOr('steam', 'Steam', 'Steam');
  if (!data) return fallback;
  if (style === 'activity') return <Shell title="Steam activity">{!(data.activity ?? []).length ? <Message text="Friends coming online and starting games show here" /> : <List>
    {(data.activity as ServiceData[]).map((event, index) => <Row key={`${event.id}-${event.at}-${index}`} title={event.name} detail={`${event.kind === 'playing' ? `started ${event.game}` : event.kind === 'online' ? 'came online' : 'went offline'} · ${ago(event.at, now)}`} dot={event.kind === 'playing' ? colors.mint : event.kind === 'online' ? colors.blue : colors.faint} />)}
  </List>}</Shell>;
  return <Shell title={`Steam · ${data.online ?? 0}/${data.total ?? 0} online`}><List>{(data.friends ?? []).map((friend: ServiceData) => <View key={friend.id} style={styles.cardHead}>
    <Avatar uri={friend.avatar} />
    <View style={styles.grow}>
      <Text style={[styles.rowTitle, friend.game ? { color: colors.mint } : friend.state ? { color: colors.blue } : null]} numberOfLines={1}>{friend.name}</Text>
      <Text style={styles.faint} numberOfLines={1}>{friend.game ?? STEAM_STATES[friend.state ?? 0] ?? 'Online'}</Text>
    </View>
  </View>)}</List></Shell>;
}

function SteamLibrary() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const control = useControl();
  const covers = useStyle('covers') === 'covers';
  const [data, fallback] = useServiceOr('steam_library', 'Library', 'Steam');
  if (!data) return fallback;
  const games: ServiceData[] = data.games ?? [];
  if (!games.length) return <Shell title="Library"><Message text={data.found === false ? 'Steam isn’t installed on the PC' : 'No games installed'} /></Shell>;
  const launch = (game: ServiceData) => (control && game.state === 'ready' ? () => sendServiceAction('steam_library', 'launch', game.id) : undefined);
  const note = (game: ServiceData) => (game.id === data.running ? 'Playing now' : game.state === 'ready' ? `${game.sizeGb} GB` : `${game.state}${game.progress !== null && game.progress !== undefined ? ` ${Math.round(game.progress * 100)}%` : ''}`);
  if (!covers) return <Shell title="Library"><List>{games.map((game) => <Row key={game.id} title={game.name} detail={note(game)} dot={game.id === data.running ? colors.mint : undefined} onPress={launch(game)} />)}</List></Shell>;
  return <Shell title="Library"><ScrollView style={{ flex: 1 }} contentContainerStyle={styles.tiles} nestedScrollEnabled>{games.map((game) => {
    const press = launch(game);
    return <Pressable key={game.id} disabled={!press} style={styles.cover} onPress={() => { haptic.select(); press?.(); }} accessibilityRole="button" accessibilityLabel={`${game.name}, ${note(game)}`}>
      <Image source={{ uri: game.cover }} style={styles.coverImage} resizeMode="cover" />
      <Text style={styles.faint} numberOfLines={1}>{game.id === data.running ? '▶ ' : ''}{game.name}</Text>
    </Pressable>;
  })}</ScrollView></Shell>;
}

// --- Discord and Slack ------------------------------------------------------------------------------------------

function Discord() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const now = useNow(60_000);
  const style = useStyle('overview');
  const control = useControl();
  const [data, fallback] = useServiceOr('discord', 'Discord', 'Discord');
  if (!data) return fallback;
  if (data.connected !== true) return <Shell title="Discord"><Message text={data.error ?? 'Connecting to Discord…'} /></Shell>;
  const act = (action: string, id?: string) => sendServiceAction('discord', action, id);
  const members: ServiceData[] = data.members ?? [];
  const people = <List>{members.map((member) => <View key={member.id} style={styles.cardHead}>
    <View style={[styles.ring, member.speaking && { borderColor: colors.mint }]}><Avatar uri={member.avatar} /></View>
    <Text style={[styles.rowTitle, styles.grow]} numberOfLines={1}>{member.name}</Text>
    <Text style={styles.faint}>{member.deafened ? 'deafened' : member.muted ? 'muted' : ''}</Text>
  </View>)}</List>;
  if (style === 'members') return <Shell title={data.channel?.name ?? 'Voice'}>{data.channel ? people : <Message text="Not in a voice channel" />}</Shell>;
  if (style === 'chat') return <Shell title={data.channel ? `# ${data.channel.name}` : 'Chat'}>{!data.chat ? <Message text="Turn on Chat in Connections › Discord" /> : !data.channel ? <Message text="Join a voice channel to see its chat" /> : <List>
    {(data.messages ?? []).map((message: ServiceData) => <View key={message.id} style={styles.message}><Text style={styles.rowTitle}>{message.author}{message.bot ? ' · bot' : ''}</Text><Text style={styles.small}>{own(message.text)}</Text></View>)}
  </List>}</Shell>;
  if (style === 'pings') return <Shell title="Pings">
    {control && (data.notifications ?? []).length ? <View style={styles.buttons}><Button label="Clear" onPress={() => act('clear')} /></View> : null}
    {!(data.notifications ?? []).length ? <Message text="No pings" /> : <List>{(data.notifications as ServiceData[]).map((note, index) => <Row key={`${note.at}-${index}`} title={note.title} detail={`${note.body ? `${note.body} · ` : ''}${ago(note.at, now)}`} />)}</List>}
  </Shell>;
  if (style === 'channels') return <Shell title="Voice channels"><List>{(data.channels ?? []).map((channel: ServiceData) => <Row key={channel.id} title={channel.name} detail={channel.guild} dot={channel.id === data.channel?.id ? colors.mint : undefined} onPress={control ? () => act('join', channel.id) : undefined} />)}</List></Shell>;
  return <Shell title={data.user ? `Discord · ${data.user}` : 'Discord'}>
    <Text style={styles.rowTitle} numberOfLines={1}>{data.channel ? `🔊 ${data.channel.name}` : 'Not in a voice channel'}</Text>
    <View style={styles.buttons}>
      <Button label={data.muted ? 'Unmute' : 'Mute'} active={data.muted} tone={colors.red} onPress={() => act('mute')} />
      <Button label={data.deafened ? 'Undeafen' : 'Deafen'} active={data.deafened} tone={colors.red} onPress={() => act('deafen')} />
      {data.channel ? <Button label="Leave" onPress={() => act('leave')} /> : null}
    </View>
    {data.inputMode === 'PUSH_TO_TALK' ? <Text style={styles.faint}>Push to talk</Text> : null}
    {data.channel ? people : null}
  </Shell>;
}

function Slack() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const scale = useScale();
  const now = useNow(60_000);
  const compact = useStyle('list') === 'compact';
  const [data, fallback] = useServiceOr('slack', 'Slack', 'Slack');
  if (!data) return fallback;
  if (data.connected !== true) return <Shell title="Slack"><Message text={data.error ?? 'Connecting…'} /></Shell>;
  const count = `${data.count}${data.capped ? '+' : ''}`;
  if (compact) return <Shell title="Slack"><View style={styles.center}>
    <Text style={[styles.big, { fontSize: Math.round(40 * scale) }]}>{count}</Text>
    <Text style={styles.muted}>unread mentions and messages</Text>
  </View></Shell>;
  return <Shell title={`Slack · ${count} unread`}>{!(data.items ?? []).length ? <Message text="All caught up" /> : <List>
    {(data.items as ServiceData[]).map((item, index) => <Row key={`${item.at}-${index}`} title={item.kind === 'dm' ? item.sender : `${item.sender} in ${item.conversation}`} detail={`${item.text ? `${item.text} · ` : ''}${ago(item.at, now)}`} dot={item.kind === 'dm' ? colors.accent : colors.warnFill} />)}
  </List>}</Shell>;
}

// --- Feeds, photos, cameras, notifications ------------------------------------------------------------------------

function Feeds() {
  const styles = useStyles(makeStyles);
  const scale = useScale();
  const now = useNow(60_000);
  const control = useControl();
  const headline = useStyle('list') === 'headline';
  const [data, fallback] = useServiceOr('feeds', 'Feeds', 'Feeds');
  const items: ServiceData[] = data?.items ?? [];
  const [page, next] = usePage(items.length, 8000);
  if (!data) return fallback;
  const open = (item: ServiceData) => (control && data.canOpen && item.openable ? () => sendServiceAction('feeds', 'open', item.id) : undefined);
  if (!items.length) return <Shell title="Feeds"><Message text={(data.errors ?? [])[0] ?? 'Add feeds in Connections on the PC'} /></Shell>;
  if (headline) {
    const item = items[page];
    return <Shell title={item.source}><Pressable style={styles.center} onPress={next} onLongPress={open(item)} accessibilityRole="button" accessibilityHint="Tap for the next story, hold to open it on the PC">
      <Text style={[styles.headline, { fontSize: Math.round(18 * scale) }]} numberOfLines={5}>{own(item.title)}</Text>
      <Text style={styles.faint}>{item.published ? ago(item.published, now) : ''} · {page + 1}/{items.length}</Text>
    </Pressable></Shell>;
  }
  return <Shell title="Feeds"><List>{items.map((item) => <Row key={item.id} title={item.title} detail={[item.source, item.published ? ago(item.published, now) : ''].filter(Boolean).join(' · ')} onPress={open(item)} />)}</List></Shell>;
}

function Photos() {
  const styles = useStyles(makeStyles);
  const control = useControl();
  const framed = useStyle('fill') === 'framed';
  const data = useService('photos');
  if (!data?.image) return <Shell title="Photos"><Message text={data?.error ?? 'Turn on Immich in Connections on the PC'} /></Shell>;
  const image = <Image source={{ uri: data.image }} style={[styles.photo, framed && styles.framed]} resizeMode={framed ? 'contain' : 'cover'} accessibilityLabel="Photo from Immich" />;
  return control ? <Pressable style={{ flex: 1 }} onPress={() => { haptic.select(); sendServiceAction('photos', 'next'); }} accessibilityRole="button" accessibilityHint="Shows the next photo">{image}</Pressable> : <View style={{ flex: 1 }}>{image}</View>;
}

function Cameras() {
  const styles = useStyles(makeStyles);
  const grid = useStyle('single') === 'grid';
  const [data, fallback] = useServiceOr('camera', 'Camera', 'Cameras');
  if (!data) return fallback;
  const cameras: ServiceData[] = (data.cameras ?? []).slice(0, grid ? 4 : 1);
  if (!cameras.length) return <Shell title="Camera"><Message text="Add a camera in Connections on the PC" /></Shell>;
  const stateText: Record<string, string> = { connecting: 'Connecting…', unreachable: 'Camera unreachable', auth: 'The camera refused the login', noFfmpeg: 'Install ffmpeg on the PC for RTSP cameras', badPicture: 'The camera sent no picture' };
  return <View style={[styles.cameraGrid, grid && cameras.length > 1 && styles.tiles]}>{cameras.map((camera) => <View key={camera.name} style={grid && cameras.length > 1 ? styles.cameraCell : styles.photo}>
    {camera.image ? <Image source={{ uri: camera.image }} style={styles.photo} resizeMode="cover" accessibilityLabel={camera.name} /> : <Message text={stateText[camera.state] ?? camera.state} />}
    <Text style={styles.cameraName}>{camera.name}{camera.state !== 'live' && camera.image ? ' · paused' : ''}</Text>
  </View>)}</View>;
}

function Notifications() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const now = useNow(60_000);
  const notes = useNotes();
  const tone = (level: string) => (level === 'error' ? colors.red : level === 'warning' ? colors.warnFill : level === 'success' ? colors.mint : colors.accent);
  if (useStyle('list') === 'latest') {
    const note = notes[0];
    return <Shell title="Notifications">{!note ? <Message text="Nothing yet" /> : <View style={styles.center}>
      <Text style={[styles.headline, { color: tone(note.level) }]} numberOfLines={2}>{own(note.title || note.text)}</Text>
      {note.title && note.text ? <Text style={styles.small} numberOfLines={4}>{own(note.text)}</Text> : null}
      <Text style={styles.faint}>{ago(note.at, now)}</Text>
    </View>}</Shell>;
  }
  return <Shell title="Notifications">
    {notes.length ? <View style={styles.buttons}><Pressable style={styles.button} onPress={() => { haptic.select(); clearNotes(); }} accessibilityRole="button"><Text style={styles.buttonText}>Clear</Text></Pressable></View> : null}
    {!notes.length ? <Message text="Scripts on the PC send notes here (Connections › Notifications)" /> : <List>{notes.map((note, index) => <Row key={`${note.at}-${index}`} title={note.title || note.text} detail={`${note.title ? `${note.text} · ` : ''}${ago(note.at, now)}`} dot={tone(note.level)} />)}</List>}
  </Shell>;
}

/** The group C faces; anything else is not one of them. */
export function ServiceFace({ face, on }: { face: string; on: boolean }) {
  switch (face) {
    case 'hackernews': return <HackerNews on={on} />;
    case 'exchange': return <Exchange on={on} />;
    case 'crypto': return <Crypto on={on} />;
    case 'github': return <GitHub />;
    case 'github_stars': return <GitHubStars />;
    case 'docker': return <Docker />;
    case 'dev': return <Dev />;
    case 'home_assistant': return <HomeAssistant />;
    case 'mqtt': return <Mqtt />;
    case 'klipper': return <Printers face="klipper" />;
    case 'bambu': return <Printers face="bambu" />;
    case 'obs': return <Obs />;
    case 'steam': return <Steam />;
    case 'steam_library': return <SteamLibrary />;
    case 'discord': return <Discord />;
    case 'slack': return <Slack />;
    case 'feeds': return <Feeds />;
    case 'photos': return <Photos />;
    case 'camera': return <Cameras />;
    case 'notifications': return <Notifications />;
    default: return <Shell title="Info"><Message text="Update Open Dock on this phone for this tile" /></Shell>;
  }
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  ...makeInfoStyles(colors),
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 38, paddingVertical: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  rowTitle: { color: colors.text, fontSize: 13, fontWeight: '600' },
  value: { color: colors.text, fontSize: 13, fontVariant: ['tabular-nums'] },
  dot: { width: 8, height: 8, borderRadius: 4 },
  section: { color: colors.muted, fontSize: 11, fontWeight: '600', marginTop: 8, textTransform: 'uppercase', letterSpacing: 0.6 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingVertical: 4 },
  button: { minHeight: 32, minWidth: 32, paddingHorizontal: 10, borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  buttonText: { color: colors.text, fontSize: 12, fontWeight: '600' },
  off: { opacity: 0.6 },
  bar: { height: 6, borderRadius: 3, backgroundColor: colors.panelRaised, overflow: 'hidden', marginVertical: 4 },
  barFill: { height: 6, borderRadius: 3 },
  card: { paddingVertical: 8, gap: 2, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36 },
  chip: { color: colors.muted, fontSize: 11, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, backgroundColor: colors.bg, overflow: 'hidden' },
  mixer: { paddingBottom: 4 },
  avatar: { width: 28, height: 28, borderRadius: 14 },
  avatarEmpty: { backgroundColor: colors.bg },
  ring: { borderRadius: 16, borderWidth: 2, borderColor: 'transparent', padding: 1 },
  message: { paddingVertical: 4, gap: 1 },
  cover: { flexBasis: '46%', flexGrow: 1, gap: 2 },
  coverImage: { width: '100%', aspectRatio: 460 / 215, borderRadius: 6, backgroundColor: colors.bg },
  photo: { flex: 1, width: '100%', borderRadius: 8, overflow: 'hidden', backgroundColor: colors.bg },
  framed: { borderWidth: 6, borderColor: colors.panelRaised },
  cameraGrid: { flex: 1, width: '100%', gap: 4 },
  cameraCell: { flexBasis: '48%', flexGrow: 1, aspectRatio: 16 / 9, borderRadius: 8, overflow: 'hidden', backgroundColor: colors.bg },
  cameraName: { position: 'absolute', left: 6, bottom: 4, color: colors.text, fontSize: 11, fontWeight: '600', backgroundColor: fade(colors.bg, 0.6), paddingHorizontal: 4, borderRadius: 3, overflow: 'hidden' },
});
