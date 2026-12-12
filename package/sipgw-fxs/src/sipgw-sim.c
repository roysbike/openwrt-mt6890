// SPDX-License-Identifier: GPL-2.0-only
/*
 * sipgw-sim: calls on the SIM (VoLTE) through Asterisk.
 *
 * Incoming: the modem's call list (AT+CLCC via mipc_wan_cli) shows a ringing
 * call -> AMI Originate Local/s@sipgw-sim-in (rings the phone group), then
 * Dial(UnicastRTP/127.0.0.1:<port>/c(slin16)). When a phone answers,
 * the UnicastRTP channel appears (AMI Newchannel): we answer the SIM call
 * (ATA), turn the modem speech path on and carry the voice between the modem
 * (AFE: DL2 -> PCM_2 uplink, PCM_2 downlink -> UL2) and Asterisk over RTP,
 * 16 kHz both ways (wideband end to end): L16 from Asterisk, G.722 to it. Either side hanging up ends both.
 *
 * Original work for the D-Link DWR-2000M fork.
 */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <syslog.h>
#include <time.h>
#include <unistd.h>

#include "g722enc.h"
#include <sound/asound.h>

static const char *opt_ami_user = "sipgw-sim";
static const char *opt_ami_secret;
static int opt_port = 9320;
static int opt_debug;
static volatile sig_atomic_t quit;

static void logm(int prio, const char *fmt, ...)
{
	va_list ap;
	if (prio == LOG_DEBUG && !opt_debug) return;
	va_start(ap, fmt);
	if (opt_debug) { vfprintf(stderr, fmt, ap); fputc('\n', stderr); }
	else vsyslog(prio, fmt, ap);
	va_end(ap);
}

static int64_t now_ms(void)
{
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

/* ---------------------------------------------------------------- modem */
static int sim_at(const char *at, char *out, size_t sz)
{
	char cmd[160], line[256];
	FILE *f;
	size_t n = 0;
	snprintf(cmd, sizeof(cmd), "export LD_LIBRARY_PATH=; mipc_wan_cli --at_cmd_old '%s' 2>&1", at);
	if (!(f = popen(cmd, "r"))) return -1;
	if (out && sz) out[0] = 0;
	while (fgets(line, sizeof(line), f))
		if (out && n + strlen(line) < sz) { strcpy(out + n, line); n += strlen(line); }
	return pclose(f);
}

static void mixer(const char *name, int on)
{
	char cmd[200];
	snprintf(cmd, sizeof(cmd), "export LD_LIBRARY_PATH=; amixer -c0 -q cset name='%s' %s", name, on ? "on" : "off");
	if (system(cmd) != 0) logm(LOG_WARNING, "amixer %s failed", name);
}

/* modem speech <-> CPU instead of modem <-> SLIC */
static void route_cpu(int on)
{
	mixer("PCM_2_PB_CH1 DL2_CH1", on);
	mixer("UL2_CH1 PCM_2_CAP_CH1", on);
	mixer("UL2_CH2 PCM_2_CAP_CH1", on);
	if (on) {   /* the direct SLIC path would mix the analog line into the call */
		mixer("PCM_2_PB_CH1 ETDM_CAP_CH1", 0);
		mixer("PCM_2_PB_CH2 ETDM_CAP_CH1", 0);
		mixer("ETDM_PB_CH1 PCM_2_CAP_CH1", 0);
		mixer("ETDM_PB_CH1 PCM_2_CAP_CH2", 0);
	}
}

/* stock "speech on"; the SLIC library keeps it on and a repeated on is
   ignored, so it is cycled for every call and left on */
static void speech_cycle(void)
{
	static int (*fn)(int);
	static int tried;
	int r0, r1;
	if (!tried) {
		void *h = dlopen("libaudio-ctrl-service-interface.so", RTLD_NOW);
		tried = 1;
		if (h) fn = (int (*)(int))dlsym(h, "audio_ctrl_service_speech_on");
		if (!fn) logm(LOG_ERR, "speech: %s", dlerror());
	}
	if (!fn) return;
	r0 = fn(0);
	usleep(100000);
	r1 = fn(1);
	logm(LOG_INFO, "speech restarted: %d/%d", r0, r1);
}

/* ---------------------------------------------------------------- PCM */
#define RATE 16000
#define PERIOD 320            /* 20 ms */
#define PERIODS 8
#define PLAY_DEV 2            /* DL2 */
#define CAP_DEV 6             /* UL2 */

static void mask_set(struct snd_pcm_hw_params *p, int n, unsigned v)
{
	struct snd_mask *m = &p->masks[n - SNDRV_PCM_HW_PARAM_FIRST_MASK];
	memset(m, 0, sizeof(*m));
	m->bits[v >> 5] |= 1u << (v & 31);
}

static void iv_set(struct snd_pcm_hw_params *p, int n, unsigned v)
{
	struct snd_interval *i = &p->intervals[n - SNDRV_PCM_HW_PARAM_FIRST_INTERVAL];
	i->min = i->max = v; i->openmin = i->openmax = 0; i->integer = 1; i->empty = 0;
}

static int pcm_open(int dev, int play)
{
	struct snd_pcm_hw_params hw;
	struct snd_pcm_sw_params sw;
	char path[40];
	int fd, i;

	snprintf(path, sizeof(path), "/dev/snd/pcmC0D%d%c", dev, play ? 'p' : 'c');
	fd = open(path, O_RDWR | O_CLOEXEC);
	if (fd < 0) { logm(LOG_ERR, "%s: %s", path, strerror(errno)); return -1; }
	memset(&hw, 0, sizeof(hw));
	for (i = 0; i <= SNDRV_PCM_HW_PARAM_LAST_MASK - SNDRV_PCM_HW_PARAM_FIRST_MASK; i++)
		memset(&hw.masks[i], 0xff, sizeof(hw.masks[i]));
	for (i = 0; i <= SNDRV_PCM_HW_PARAM_LAST_INTERVAL - SNDRV_PCM_HW_PARAM_FIRST_INTERVAL; i++)
		hw.intervals[i].max = ~0u;
	hw.rmask = ~0u;
	mask_set(&hw, SNDRV_PCM_HW_PARAM_ACCESS, SNDRV_PCM_ACCESS_RW_INTERLEAVED);
	mask_set(&hw, SNDRV_PCM_HW_PARAM_FORMAT, SNDRV_PCM_FORMAT_S16_LE);
	mask_set(&hw, SNDRV_PCM_HW_PARAM_SUBFORMAT, SNDRV_PCM_SUBFORMAT_STD);
	iv_set(&hw, SNDRV_PCM_HW_PARAM_SAMPLE_BITS, 16);
	iv_set(&hw, SNDRV_PCM_HW_PARAM_FRAME_BITS, 32);
	iv_set(&hw, SNDRV_PCM_HW_PARAM_CHANNELS, 2);
	iv_set(&hw, SNDRV_PCM_HW_PARAM_RATE, RATE);
	iv_set(&hw, SNDRV_PCM_HW_PARAM_PERIOD_SIZE, PERIOD);
	iv_set(&hw, SNDRV_PCM_HW_PARAM_PERIODS, PERIODS);
	if (ioctl(fd, SNDRV_PCM_IOCTL_HW_PARAMS, &hw) < 0) { logm(LOG_ERR, "%s hw_params: %s", path, strerror(errno)); close(fd); return -1; }
	memset(&sw, 0, sizeof(sw));
	sw.period_step = 1;
	sw.avail_min = PERIOD;
	sw.start_threshold = play ? PERIOD * 2 : 1;
	sw.stop_threshold = PERIOD * PERIODS;
	sw.silence_size = 0;        /* never: kernel silence fill crashes on AFE SRAM */
	sw.boundary = PERIOD * PERIODS;
	while (sw.boundary * 2 <= 0x7fffffffUL - PERIOD * PERIODS) sw.boundary *= 2;
	if (ioctl(fd, SNDRV_PCM_IOCTL_SW_PARAMS, &sw) < 0 || ioctl(fd, SNDRV_PCM_IOCTL_PREPARE) < 0) {
		logm(LOG_ERR, "%s sw_params/prepare: %s", path, strerror(errno)); close(fd); return -1;
	}
	return fd;
}

static void pcm_close(int fd)
{
	if (fd < 0) return;
	ioctl(fd, SNDRV_PCM_IOCTL_DROP);
	close(fd);
}

/* ---------------------------------------------------------------- RTP (slin16) */
/* Asterisk's UnicastRTP channel sends L16 (16 kHz, big-endian) to our port; we
   answer in G.722 (see rtp_send). Asterisk converts to the phone's codec */
static int rtp_fd = -1;
static struct g722_enc g722;   /* encoder state: audio thread, reset per call */
static struct sockaddr_in rtp_peer;
static int rtp_have_peer, rtp_pt = -1;
static uint16_t rtp_seq;
static uint32_t rtp_ts, rtp_ssrc;
static pthread_mutex_t rtp_lock = PTHREAD_MUTEX_INITIALIZER;
static volatile int64_t rtp_last_rx;
static volatile unsigned rtp_nrx, rtp_ntx;

#define JB 16000              /* 1 s of 16 kHz samples */
static int16_t jb[JB];
static int jb_r, jb_w, jb_n;
static pthread_mutex_t jb_lock = PTHREAD_MUTEX_INITIALIZER;

static void jb_put(const int16_t *s, int n)
{
	pthread_mutex_lock(&jb_lock);
	while (n-- > 0) {
		if (jb_n == JB) { jb_r = (jb_r + 1) % JB; jb_n--; }
		jb[jb_w] = *s++; jb_w = (jb_w + 1) % JB; jb_n++;
	}
	pthread_mutex_unlock(&jb_lock);
}

static void jb_get(int16_t *s, int n)
{
	int got = 0;
	pthread_mutex_lock(&jb_lock);
	while (got < n && jb_n > 0) { s[got++] = jb[jb_r]; jb_r = (jb_r + 1) % JB; jb_n--; }
	pthread_mutex_unlock(&jb_lock);
	while (got < n) s[got++] = 0;
}

static void rtp_reset(void)
{
	pthread_mutex_lock(&rtp_lock);
	rtp_have_peer = 0;
	rtp_pt = -1;
	rtp_seq = (uint16_t)rand();
	rtp_ts = (uint32_t)rand();
	rtp_ssrc = ((uint32_t)rand() << 16) ^ (uint32_t)rand();
	g722_enc_init(&g722);   /* before audio_start(): the audio thread is not running */
	pthread_mutex_unlock(&rtp_lock);
	pthread_mutex_lock(&jb_lock); jb_r = jb_w = jb_n = 0; pthread_mutex_unlock(&jb_lock);
	rtp_last_rx = 0;
}

static void rtp_send(const int16_t *s, int n)
{
	unsigned char p[12 + PERIOD * 2];
	struct sockaddr_in to;
	int i;
	pthread_mutex_lock(&rtp_lock);
	if (!rtp_have_peer || rtp_pt < 0) { pthread_mutex_unlock(&rtp_lock); return; }
	to = rtp_peer;
	/* Toward Asterisk we send G.722 (static type 9, 16 kHz audio): without SDP
	   Asterisk 20 drops our dynamic 118, and the static L16 types (10/11) mean
	   8 kHz to it, so 16 kHz sent as those plays at half speed */
	p[0] = 0x80; p[1] = 9;
	p[2] = (unsigned char)(rtp_seq >> 8); p[3] = (unsigned char)rtp_seq; rtp_seq++;
	p[4] = (unsigned char)(rtp_ts >> 24); p[5] = (unsigned char)(rtp_ts >> 16);
	p[6] = (unsigned char)(rtp_ts >> 8); p[7] = (unsigned char)rtp_ts; rtp_ts += (uint32_t)n / 2;   /* G.722 RTP clock is 8000 */
	p[8] = (unsigned char)(rtp_ssrc >> 24); p[9] = (unsigned char)(rtp_ssrc >> 16);
	p[10] = (unsigned char)(rtp_ssrc >> 8); p[11] = (unsigned char)rtp_ssrc;
	pthread_mutex_unlock(&rtp_lock);
	i = g722_encode(&g722, p + 12, s, n);
	if (sendto(rtp_fd, p, 12 + i, 0, (void *)&to, sizeof(to)) > 0) rtp_ntx++;
}

static void rtp_read(void)
{
	unsigned char p[2048];
	struct sockaddr_in from;
	socklen_t fl = sizeof(from);
	int16_t s[1024];
	ssize_t n = recvfrom(rtp_fd, p, sizeof(p), 0, (void *)&from, &fl);
	int off, i, cnt;
	if (n < 12 || (p[0] >> 6) != 2) return;
	off = 12 + 4 * (p[0] & 0x0f);
	if (p[0] & 0x10) {            /* header extension */
		if (n < off + 4) return;
		off += 4 + 4 * ((p[off + 2] << 8) | p[off + 3]);
	}
	if (n <= off) return;
	if ((p[1] & 0x7f) < 96) {     /* a static type (G.711...): not the L16 we asked for */
		static int64_t warned;
		if (now_ms() - warned > 5000) { warned = now_ms(); logm(LOG_WARNING, "RTP payload type %d is not L16: ignored", p[1] & 0x7f); }
		return;
	}
	pthread_mutex_lock(&rtp_lock);
	rtp_peer = from;          /* answer to where Asterisk sends from */
	rtp_have_peer = 1;
	rtp_pt = p[1] & 0x7f;
	pthread_mutex_unlock(&rtp_lock);
	rtp_last_rx = now_ms();
	rtp_nrx++;
	cnt = (int)((n - off) / 2);
	if (cnt > 1024) cnt = 1024;
	for (i = 0; i < cnt; i++) s[i] = (int16_t)((p[off + 2 * i] << 8) | p[off + 2 * i + 1]);
	jb_put(s, cnt);
}

static int16_t clip(float v) { return v > 32767 ? 32767 : v < -32768 ? -32768 : (int16_t)lrintf(v); }

/* automatic gain on the modem downlink: a whispering caller is raised up to
   +20 dB, loud speech is left alone */
#define AGC_TARGET 4000.0f           /* ~ -18 dBFS RMS */
#define AGC_GATE     60.0f           /* below: silence, gain is held */
#define AGC_MAX      10.0f           /* +20 dB */
static float agc_gain = 1.0f;
static void agc_run(int16_t *x, int n)
{
	double e = 0;
	float rms, want, g0 = agc_gain, g1;
	int i;
	for (i = 0; i < n; i++) e += (double)x[i] * x[i];
	rms = (float)sqrt(e / n);
	g1 = g0;
	if (rms > AGC_GATE) {
		want = AGC_TARGET / rms;
		if (want > AGC_MAX) want = AGC_MAX;
		if (want < 1.0f) want = 1.0f;
		if (want < g1) g1 = g1 * 0.5f + want * 0.5f;     /* loud: drop fast */
		else g1 = g1 * 1.025f > want ? want : g1 * 1.025f; /* ~10 dB/s up */
	}
	agc_gain = g1;
	for (i = 0; i < n; i++) {
		float v = x[i] * (g0 + (g1 - g0) * i / n);
		if (v > 24000.0f) v = 24000.0f + (v - 24000.0f) * 0.25f;   /* soft knee */
		else if (v < -24000.0f) v = -24000.0f + (v + 24000.0f) * 0.25f;
		x[i] = clip(v);
	}
}

static volatile int audio_run;
static pthread_t audio_th;

#define JB_TARGET 960         /* 60 ms at 16 kHz before playing out */
#define JB_HIGH   4000        /* 250 ms: drop back to the target (clock drift) */

static void *audio_loop(void *arg)
{
	int pfd, cfd, i, playing = 0;
	int16_t cap[PERIOD * 2], play[PERIOD * 2], mono[PERIOD];
	(void)arg;

	int64_t next_stat = now_ms() + 3000;
	double e = 0;
	long ne = 0;
	agc_gain = 1.0f;
	rtp_nrx = rtp_ntx = 0;
	/* debugging: touch /tmp/sipgw-sim.dump to record the next call (60 s max,
	   16 kHz stereo: left = modem downlink, right = what goes to Asterisk) */
	FILE *dump = access("/tmp/sipgw-sim.dump", F_OK) == 0 ? fopen("/tmp/sipgw-sim-call.raw", "w") : NULL;
	long dumped = 0;
	int16_t pre[PERIOD];
	pfd = pcm_open(PLAY_DEV, 1);
	cfd = pcm_open(CAP_DEV, 0);
	if (pfd < 0 || cfd < 0) { pcm_close(pfd); pcm_close(cfd); audio_run = 0; return NULL; }
	memset(play, 0, sizeof(play));
	for (i = 0; i < 2; i++) {     /* prime the playback */
		struct snd_xferi x = { .buf = play, .frames = PERIOD };
		ioctl(pfd, SNDRV_PCM_IOCTL_WRITEI_FRAMES, &x);
	}
	ioctl(cfd, SNDRV_PCM_IOCTL_START);
	while (audio_run) {
		struct snd_xferi x = { .buf = cap, .frames = PERIOD };
		int n;
		if (ioctl(cfd, SNDRV_PCM_IOCTL_READI_FRAMES, &x) < 0) {
			logm(LOG_DEBUG, "capture: %s", strerror(errno));
			ioctl(cfd, SNDRV_PCM_IOCTL_PREPARE);
			ioctl(cfd, SNDRV_PCM_IOCTL_START);
			continue;
		}
		/* modem downlink -> Asterisk */
		for (i = 0; i < PERIOD; i++) { mono[i] = cap[2 * i]; e += (double)mono[i] * mono[i]; }
		ne += PERIOD;
		if (now_ms() >= next_stat) {   /* call health in the log, every 5 s */
			struct sockaddr_in pe;
			int have;
			pthread_mutex_lock(&rtp_lock); pe = rtp_peer; have = rtp_have_peer; pthread_mutex_unlock(&rtp_lock);
			logm(LOG_INFO, "audio: modem level %d, gain %.1f, RTP in %u out %u, peer %s:%d",
				(int)sqrt(e / (ne ? ne : 1)), agc_gain, rtp_nrx, rtp_ntx, have ? inet_ntoa(pe.sin_addr) : "-", have ? ntohs(pe.sin_port) : 0);
			e = 0; ne = 0; next_stat = now_ms() + 5000;
		}
		memcpy(pre, mono, sizeof(pre));
		agc_run(mono, PERIOD);
		rtp_send(mono, PERIOD);
		if (dump && dumped < 60L * RATE) {
			int16_t st2[PERIOD * 2];
			for (i = 0; i < PERIOD; i++) { st2[2 * i] = pre[i]; st2[2 * i + 1] = mono[i]; }
			fwrite(st2, sizeof(st2), 1, dump);
			dumped += PERIOD;
		}
		/* Asterisk -> modem uplink, after a 60 ms cushion */
		pthread_mutex_lock(&jb_lock);
		n = jb_n;
		if (n > JB_HIGH) {
			int drop = n - JB_TARGET;
			jb_r = (jb_r + drop) % JB; jb_n -= drop;
			logm(LOG_DEBUG, "jitter buffer: dropped %d samples", drop);
		}
		pthread_mutex_unlock(&jb_lock);
		if (!playing && n >= JB_TARGET) playing = 1;
		if (playing && n < PERIOD) { playing = 0; logm(LOG_DEBUG, "jitter buffer: underrun"); }
		if (playing) jb_get(mono, PERIOD);
		else memset(mono, 0, sizeof(mono));
		for (i = 0; i < PERIOD; i++) play[2 * i] = play[2 * i + 1] = mono[i];
		x.buf = play; x.frames = PERIOD;
		if (ioctl(pfd, SNDRV_PCM_IOCTL_WRITEI_FRAMES, &x) < 0) {
			logm(LOG_DEBUG, "playback: %s", strerror(errno));
			ioctl(pfd, SNDRV_PCM_IOCTL_PREPARE);
			ioctl(pfd, SNDRV_PCM_IOCTL_WRITEI_FRAMES, &x);
		}
	}
	pcm_close(pfd);
	pcm_close(cfd);
	if (dump) fclose(dump);
	return NULL;
}

static void audio_start(void)
{
	if (audio_run) return;
	audio_run = 1;
	if (pthread_create(&audio_th, NULL, audio_loop, NULL)) { audio_run = 0; logm(LOG_ERR, "audio thread"); }
}

static void audio_stop(void)
{
	if (!audio_run) return;
	audio_run = 0;
	pthread_join(audio_th, NULL);
}

/* ---------------------------------------------------------------- AMI */
static int ami_fd = -1;
static char ami_buf[32768];
static int ami_len;
static int64_t ami_retry;
static unsigned seq;

static void ami_close(void)
{
	if (ami_fd >= 0) close(ami_fd);
	ami_fd = -1;
	ami_len = 0;
	ami_retry = now_ms() + 3000;
}

static int ami_cmd(const char *fmt, ...)
{
	char b[1024];
	va_list ap;
	int n;
	if (ami_fd < 0) return -1;
	va_start(ap, fmt);
	n = vsnprintf(b, sizeof(b) - 4, fmt, ap);
	va_end(ap);
	if (n < 0 || n >= (int)sizeof(b) - 4) return -1;
	memcpy(b + n, "\r\n", 3);
	n += 2;
	return send(ami_fd, b, n, MSG_NOSIGNAL) == n ? 0 : -1;
}

static void ami_connect(void)
{
	struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons(5038) };
	a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	ami_fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
	if (ami_fd < 0 || connect(ami_fd, (void *)&a, sizeof(a)) < 0) { ami_close(); return; }
	ami_cmd("Action: Login\r\nUsername: %s\r\nSecret: %s\r\nEvents: call\r\n",
		opt_ami_user, opt_ami_secret ? opt_ami_secret : "");
	logm(LOG_INFO, "AMI connected");
}

static const char *hdr(const char *msg, const char *key, char *out, size_t sz)
{
	size_t kl = strlen(key);
	const char *p = msg;
	out[0] = 0;
	while (p && *p) {
		if (!strncmp(p, key, kl) && p[kl] == ':') {
			const char *v = p + kl + 1, *e;
			size_t l;
			while (*v == ' ') v++;
			e = strstr(v, "\r\n");
			l = e ? (size_t)(e - v) : strlen(v);
			if (l >= sz) l = sz - 1;
			memcpy(out, v, l); out[l] = 0;
			return out;
		}
		p = strstr(p, "\r\n");
		if (p) p += 2;
	}
	return NULL;
}

/* ---------------------------------------------------------------- calls */
enum st { IDLE, RINGING, TALK };
static const char *stname[] = { "idle", "ringing", "talk" };
static enum st st = IDLE;
static char rtp_chan_prefix[48];      /* UnicastRTP/127.0.0.1:<port>- */

static void set_state(enum st n)
{
	FILE *f;
	if (n != st) logm(LOG_INFO, "state %s -> %s", stname[st], stname[n]);
	st = n;
	if ((f = fopen("/tmp/sipgw-sim.state.tmp", "w"))) {
		fprintf(f, "%s\n", stname[st]);
		fclose(f);
		rename("/tmp/sipgw-sim.state.tmp", "/tmp/sipgw-sim.state");
	}
}

/* the modem thread: polls the call list, runs requested AT commands */
enum { SIM_NONE, SIM_INCOMING, SIM_ACTIVE, SIM_OTHER };
static int simpipe[2] = { -1, -1 };
static pthread_mutex_t sim_lock = PTHREAD_MUTEX_INITIALIZER;
static char sim_cmd[80], sim_num[40];

static void sim_request(const char *at)
{
	pthread_mutex_lock(&sim_lock);
	snprintf(sim_cmd, sizeof(sim_cmd), "%s", at);
	pthread_mutex_unlock(&sim_lock);
}

static void *sim_loop(void *arg)
{
	char buf[2048], cmd[80], num[40];
	int last = -1;
	(void)arg;
	while (!quit) {
		const char *l;
		int ev = SIM_NONE;
		pthread_mutex_lock(&sim_lock);
		snprintf(cmd, sizeof(cmd), "%s", sim_cmd);
		sim_cmd[0] = 0;
		pthread_mutex_unlock(&sim_lock);
		if (cmd[0]) { sim_at(cmd, NULL, 0); logm(LOG_INFO, "SIM: %s", cmd); }
		num[0] = 0;
		if (sim_at("AT+CLCC", buf, sizeof(buf)) >= 0)
			for (l = strstr(buf, "+CLCC:"); l; l = strstr(l + 1, "+CLCC:")) {
				int id, dir, stat;
				char n[40] = "";
				if (sscanf(l, "+CLCC: %d,%d,%d,%*d,%*d,\"%39[^\"]\"", &id, &dir, &stat, n) < 3) continue;
				if (stat == 0 || stat == 1) { ev = SIM_ACTIVE; break; }
				if (dir == 1 && (stat == 4 || stat == 5)) { ev = SIM_INCOMING; snprintf(num, sizeof(num), "%s", n); }
				else if (ev == SIM_NONE) ev = SIM_OTHER;
			}
		if (ev != last) {
			unsigned char m = (unsigned char)ev;
			pthread_mutex_lock(&sim_lock);
			snprintf(sim_num, sizeof(sim_num), "%s", num);
			pthread_mutex_unlock(&sim_lock);
			if (write(simpipe[1], &m, 1) < 0) {}
			last = ev;
		}
		usleep(cmd[0] ? 300000 : 800000);
	}
	return NULL;
}

static void call_end(int hang_sim)
{
	enum st was = st;
	audio_stop();
	if (was == TALK) route_cpu(0);
	/* stop the phones ringing / the RTP leg (whichever is still there) */
	ami_cmd("Action: Hangup\r\nChannel: /^Local\\/s@sipgw-sim-in-.*;1$/\r\n");
	if (was == TALK) ami_cmd("Action: Hangup\r\nChannel: /^UnicastRTP\\/127\\.0\\.0\\.1:%d-.*/\r\n", opt_port);
	if (hang_sim) sim_request("AT+CHUP");
	set_state(IDLE);
}

static void answered(void)
{
	if (st != RINGING) return;
	logm(LOG_INFO, "answered on a phone: answering the SIM call");
	rtp_reset();
	sim_at("ATA", NULL, 0);     /* direct: audio must not start before it */
	speech_cycle();
	route_cpu(1);
	set_state(TALK);
	audio_start();
}

static void on_ami_msg(const char *m)
{
	char ev[32], ch[160];
	if (strstr(m, "Response: Error")) { logm(LOG_WARNING, "AMI error: %.200s", m); return; }
	if (hdr(m, "ActionID", ev, sizeof(ev)) && !strcmp(ev, "rtpport") && hdr(m, "Value", ch, sizeof(ch))) {
		int port = atoi(ch);
		pthread_mutex_lock(&rtp_lock);
		if (port > 0 && port < 65536 && !rtp_have_peer) {
			memset(&rtp_peer, 0, sizeof(rtp_peer));
			rtp_peer.sin_family = AF_INET;
			rtp_peer.sin_port = htons((uint16_t)port);
			rtp_peer.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
			rtp_have_peer = 1;
			if (rtp_pt < 0) rtp_pt = 118;   /* what Asterisk sends; we send 11 */
		}
		pthread_mutex_unlock(&rtp_lock);
		logm(LOG_INFO, "Asterisk RTP port %d", port);
		return;
	}
	if (!hdr(m, "Event", ev, sizeof(ev)) || !hdr(m, "Channel", ch, sizeof(ch))) return;
	if (strncmp(ch, rtp_chan_prefix, strlen(rtp_chan_prefix))) return;
	/* the RTP leg exists only after a phone answered (Dial from Local;1) */
	if (!strcmp(ev, "Newchannel") && st == RINGING) {
		answered();
		/* where Asterisk listens, in case the phone sends nothing at first */
		ami_cmd("Action: Getvar\r\nActionID: rtpport\r\nChannel: %s\r\nVariable: UNICASTRTP_LOCAL_PORT\r\n", ch);
	}
	else if (!strcmp(ev, "Hangup") && st == TALK) { logm(LOG_INFO, "phone hung up"); call_end(1); }
}

static void ami_read(void)
{
	ssize_t n = recv(ami_fd, ami_buf + ami_len, sizeof(ami_buf) - 1 - ami_len, 0);
	char *p, *e;
	if (n <= 0) { logm(LOG_WARNING, "AMI disconnected"); ami_close(); return; }
	ami_len += n;
	ami_buf[ami_len] = 0;
	p = ami_buf;
	while ((e = strstr(p, "\r\n\r\n"))) {
		e[2] = 0;                 /* keep one CRLF for hdr() */
		on_ami_msg(p);
		p = e + 4;
	}
	ami_len -= p - ami_buf;
	memmove(ami_buf, p, ami_len);
	if (ami_len >= (int)sizeof(ami_buf) - 1) ami_len = 0;
}

static void on_sim(int ev)
{
	char num[40], clean[40];
	int i, j;
	pthread_mutex_lock(&sim_lock);
	snprintf(num, sizeof(num), "%s", sim_num);
	pthread_mutex_unlock(&sim_lock);
	logm(LOG_INFO, "SIM call: %s", ev == SIM_INCOMING ? "incoming" : ev == SIM_ACTIVE ? "active" : ev == SIM_NONE ? "none" : "other");
	switch (ev) {
	case SIM_INCOMING:
		if (st != IDLE) break;
		for (i = j = 0; num[i] && j < (int)sizeof(clean) - 1; i++)
			if ((num[i] >= '0' && num[i] <= '9') || num[i] == '+') clean[j++] = num[i];
		clean[j] = 0;
		if (ami_cmd("Action: Originate\r\nActionID: sim%u\r\nChannel: Local/s@sipgw-sim-in\r\n"
			    "Application: Dial\r\nData: UnicastRTP/127.0.0.1:%d/c(slin16)\r\n"
			    "Timeout: 120000\r\nAsync: true\r\n"
			    "CallerID: \"SIM\" <%s>\r\nVariable: SIM_NUM=%s\r\n",
			    ++seq, opt_port, clean[0] ? clean : "anonymous", clean) < 0) {
			logm(LOG_WARNING, "no AMI: SIM call not passed on");
			break;
		}
		set_state(RINGING);
		break;
	case SIM_NONE:
		if (st != IDLE) { logm(LOG_INFO, "SIM call ended"); call_end(0); }
		break;
	}
}

static void on_sig(int s) { (void)s; quit = 1; }

int main(int argc, char **argv)
{
	int c, one = 1;
	struct sockaddr_in a = { .sin_family = AF_INET };
	pthread_t th;

	while ((c = getopt(argc, argv, "u:p:d")) != -1) {
		switch (c) {
		case 'u': opt_ami_user = optarg; break;
		case 'p': opt_port = atoi(optarg); break;
		case 'd': opt_debug = 1; break;
		default:
			fprintf(stderr, "usage: sipgw-sim [-u ami_user] [-p rtp_port] [-d]\nAMI secret is read from $SIPGW_SIM_SECRET\n");
			return 2;
		}
	}
	opt_ami_secret = getenv("SIPGW_SIM_SECRET");
	openlog("sipgw-sim", LOG_PID, LOG_DAEMON);
	signal(SIGPIPE, SIG_IGN);
	signal(SIGTERM, on_sig);
	signal(SIGINT, on_sig);
	srand((unsigned)now_ms() ^ (unsigned)getpid());
	snprintf(rtp_chan_prefix, sizeof(rtp_chan_prefix), "UnicastRTP/127.0.0.1:%d-", opt_port);

	if (pipe2(simpipe, O_CLOEXEC | O_NONBLOCK) < 0) return 1;
	rtp_fd = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
	setsockopt(rtp_fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
	a.sin_port = htons(opt_port);
	a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	if (bind(rtp_fd, (void *)&a, sizeof(a)) < 0) {
		logm(LOG_ERR, "bind 127.0.0.1:%d: %s", opt_port, strerror(errno));
		return 1;
	}
	if (pthread_create(&th, NULL, sim_loop, NULL) == 0) pthread_detach(th);
	st = TALK; set_state(IDLE);
	logm(LOG_INFO, "ready: RTP slin16 on 127.0.0.1:%d", opt_port);

	while (!quit) {
		struct pollfd p[3];
		int n = 0, ia = -1;
		if (ami_fd < 0 && now_ms() >= ami_retry) ami_connect();
		p[n].fd = simpipe[0]; p[n].events = POLLIN; n++;
		p[n].fd = rtp_fd; p[n].events = POLLIN; n++;
		if (ami_fd >= 0) { ia = n; p[n].fd = ami_fd; p[n].events = POLLIN; n++; }
		poll(p, n, 1000);
		if (p[0].revents & POLLIN) {
			unsigned char m;
			while (read(simpipe[0], &m, 1) == 1) on_sim(m);
		}
		if (p[1].revents & POLLIN) rtp_read();
		if (ia >= 0 && ami_fd >= 0 && p[ia].revents & (POLLIN | POLLHUP | POLLERR)) ami_read();
	}
	if (st != IDLE) call_end(1);
	logm(LOG_INFO, "stopped");
	return 0;
}
