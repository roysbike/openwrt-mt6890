/*
 * sipgw-fxs - analog phone (FXS port) bridge for the sipgw Asterisk setup.
 *
 * Line:  vendor libqlslic.so (DXS101 SLIC), loaded with dlopen at run time,
 *        so no vendor code is linked into this program.
 * Audio: raw ALSA ioctls on the MT6890 AFE (DL1 -> ETDM to the earpiece,
 *        ETDM -> UL1 from the mouthpiece), 16 kHz. Never lets the kernel
 *        fill silence and stops with DROP: both other paths crash the
 *        vendor kernel (see docs/SESSION-NOTES-2026-12-05.md section 17).
 * Calls: Asterisk AMI (127.0.0.1:5038) for signalling and AudioSocket
 *        (TCP, 8 kHz signed linear) for the voice.
 *
 *   incoming: dialplan [sipgw-fxs-in] sends UserEvent FxsRing and waits; on
 *             off-hook we Redirect that channel to "answer", which runs
 *             AudioSocket(<uuid>,127.0.0.1:<port>) and connects to us.
 *   outgoing: off-hook -> dial tone -> digits -> Originate
 *             Local/<number>@sipgw-fxs-out with Application AudioSocket;
 *             ringback tone until the far end answers (our socket gets the
 *             connection), busy tone on failure or when the far end hangs up.
 *
 * Original work for the D-Link DWR-2000M fork. GPL-2.0-only.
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
#include <sound/asound.h>

/* ---------------------------------------------------------------- options */
static const char *opt_ext = "310";
static const char *opt_ami_user = "sipgw-fxs";
static const char *opt_ami_secret;
static int opt_port = 9310;
static int opt_country = 234;        /* MCC: UK tones/cadence (no UAE profile) */
static int opt_digit_timeout = 4;    /* s */
static int opt_debug;
static int opt_cid = 2;            /* caller ID for ql_slic_set_cid: 0 DTMF, 1 FSK SDMF, 2 FSK MDMF (number, name, date/time), -1 off */
static const char *opt_lib = "libqlslic.so";
static const char *opt_mbox;          /* voicemail box, e.g. 1@sipgw: stutter dial tone while it has new messages */
static int opt_lamp;                  /* also send the FSK message lamp (the DXS library rings the phone briefly with it) */
static int opt_sim;                   /* calls on the SIM (VoLTE) ring the phone; audio stays on the modem's own speech path */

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

/* ---------------------------------------------------------------- SLIC */
/* libqlslic API, recovered from the stock sample_slic tool */
enum { SLIC_TYPE_DXS101 = 3 };
enum { EV_NONE, EV_ONHOOK, EV_OFFHOOK, EV_DTMF, EV_FLASH };
enum { TONE_DIAL = 17, TONE_BUSY = 19, TONE_RINGBACK = 21 };
struct slic_event { int type; unsigned char dtmf; };

static int (*slic_init)(int type, int country);
static int (*slic_deinit)(void);
static int (*slic_set_event_cb)(void (*cb)(struct slic_event *));
static int (*slic_set_tone)(int enable, int type);
static int (*slic_set_ring)(int on);
static int (*slic_set_cid)(int type, const char *num, const char *name);

static int evpipe[2] = { -1, -1 };
static volatile sig_atomic_t quit;

/* ---------------------------------------------------------------- ring cadence
   ql_slic_set_ring(1) fills a cadence (40-byte bit mask, one bit = 50 ms,
   plus the number of bits used; stock: 1 s on, 4 s off) and calls
   DxsRingCadenceInit() through the library's GOT. This program exports a
   function of that name (linked with -rdynamic), so the library's call
   lands here: for a distinctive ring we rewrite the mask, then call the
   library's own DxsRingCadenceInit. Everything else (caller ID between
   rings, stop on off-hook) stays the library's. */
struct ring_cad { uint8_t bits[40]; uint32_t nbits; };
static int (*real_cad_init)(uint8_t dxs, uint8_t line, struct ring_cad *c);
static const char *ring_want = "";    /* pattern for the next ring(1) */
static const struct { const char *name; const uint8_t on_off[8]; } ring_pats[] = {
	/* durations in 50 ms steps: on, off, on, off, ... (0 ends) */
	{ "double", { 8, 4, 8, 40 } },              /* 0.4 0.2 0.4 2.0 s */
	{ "triple", { 6, 4, 6, 4, 6, 54 } },        /* 0.3 0.2 0.3 0.2 0.3 2.7 s */
	{ "short",  { 4, 4, 16, 36 } },             /* 0.2 0.2 0.8 1.8 s */
};
__attribute__((visibility("default")))
int DxsRingCadenceInit(uint8_t dxs, uint8_t line, struct ring_cad *c)
{
	size_t i, k;
	if (!real_cad_init) return -1;
	for (i = 0; c && ring_want[0] && i < sizeof(ring_pats) / sizeof(ring_pats[0]); i++) {
		uint32_t bit = 0;
		if (strcmp(ring_want, ring_pats[i].name)) continue;
		memset(c->bits, 0, sizeof(c->bits));
		for (k = 0; k < 8 && ring_pats[i].on_off[k]; k++) {
			int n;
			for (n = 0; n < ring_pats[i].on_off[k] && bit < 320; n++, bit++)
				if (!(k & 1)) c->bits[bit >> 3] |= (uint8_t)(0x80 >> (bit & 7));
		}
		c->nbits = bit;
		logm(LOG_INFO, "ring cadence %s (%u x 50 ms)", ring_want, (unsigned)bit);
		break;
	}
	return real_cad_init(dxs, line, c);
}

static void slic_cb(struct slic_event *ev)
{
	unsigned char m[2] = { (unsigned char)ev->type, ev->dtmf };
	if (write(evpipe[1], m, 2) < 0) { /* nothing sensible to do */ }
}

static int slic_load(void)
{
	void *h = dlopen(opt_lib, RTLD_NOW | RTLD_GLOBAL);
	if (!h) { logm(LOG_ERR, "dlopen %s: %s", opt_lib, dlerror()); return -1; }
#define SYM(v, n) do { *(void **)&v = dlsym(h, n); if (!v) { logm(LOG_ERR, "missing %s", n); return -1; } } while (0)
	SYM(slic_init, "ql_slic_init");
	SYM(slic_deinit, "ql_slic_deinit");
	SYM(slic_set_event_cb, "ql_slic_set_event_cb");
	SYM(slic_set_tone, "ql_slic_set_tone");
	SYM(slic_set_ring, "ql_slic_set_ring");
	SYM(slic_set_cid, "ql_slic_set_cid");
	SYM(real_cad_init, "DxsRingCadenceInit");   /* the library's own */
#undef SYM
	return 0;
}

static int cur_tone;
static void tone(int type)
{
	if (type == cur_tone) return;
	if (cur_tone) slic_set_tone(0, 1);
	if (type) slic_set_tone(1, type);
	cur_tone = type;
}

static int ringing;
static void ring(int on)
{
	if (on == ringing) return;
	slic_set_ring(on);
	ringing = on;
}

/* the library reports a digit as its value 0-9; '*' and '#' as 10 and 11
   (as most DTMF receivers do), or as the character itself */
static char dtmf_char(unsigned char d)
{
	if (d <= 9) return (char)('0' + d);
	if (d == 10) return '*';
	if (d == 11) return '#';
	if ((d >= '0' && d <= '9') || d == '*' || d == '#') return (char)d;
	return 0;
}

/* ---------------------------------------------------------------- PCM */
#define RATE 16000
#define PERIOD 320            /* 20 ms at 16 kHz */
#define PERIODS 8
#define PLAY_DEV 0            /* DL1  */
#define CAP_DEV 5             /* UL1  */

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
	sw.silence_threshold = 0;
	sw.silence_size = 0;        /* never: kernel silence fill crashes on AFE SRAM */
	sw.boundary = PERIOD * PERIODS;
	while (sw.boundary * 2 <= 0x7fffffffUL - PERIOD * PERIODS) sw.boundary *= 2;
	if (ioctl(fd, SNDRV_PCM_IOCTL_SW_PARAMS, &sw) < 0 ||
	    ioctl(fd, SNDRV_PCM_IOCTL_PREPARE) < 0) {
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

static void mixer(int on)
{
	/* same switches the manual tests used; amixer only touches controls */
	char cmd[200];
	snprintf(cmd, sizeof(cmd),
		/* LD_LIBRARY_PATH points at the stock libs for libqlslic; amixer must use the system ones */
		"export LD_LIBRARY_PATH=; amixer -c0 -q cset name='ETDM_PB_CH1 DL1_CH1' %s && amixer -c0 -q cset name='UL1_CH1 ETDM_CAP_CH1' %s",
		on ? "on" : "off", on ? "on" : "off");
	if (system(cmd) != 0) logm(LOG_WARNING, "amixer failed");
}

/* ---------------------------------------------------------------- AudioSocket */
enum { AS_HANGUP = 0x00, AS_UUID = 0x01, AS_DTMF = 0x03, AS_AUDIO = 0x10, AS_ERROR = 0xff };

/* 8 kHz jitter buffer from the socket to the earpiece */
#define JB 4000               /* 0.5 s of 8 kHz samples */
static int16_t jb[JB];
static int jb_r, jb_w, jb_n;
static pthread_mutex_t jb_lock = PTHREAD_MUTEX_INITIALIZER;

static void jb_put(const int16_t *s, int n)
{
	pthread_mutex_lock(&jb_lock);
	while (n--) {
		if (jb_n == JB) { jb_r = (jb_r + 1) % JB; jb_n--; }
		jb[jb_w] = *s++; jb_w = (jb_w + 1) % JB; jb_n++;
	}
	pthread_mutex_unlock(&jb_lock);
}

static int jb_get(int16_t *s, int n)
{
	int got = 0;
	pthread_mutex_lock(&jb_lock);
	while (got < n && jb_n) { s[got++] = jb[jb_r]; jb_r = (jb_r + 1) % JB; jb_n--; }
	pthread_mutex_unlock(&jb_lock);
	while (got < n) s[got++] = 0;
	return n;
}

static void jb_reset(void)
{
	pthread_mutex_lock(&jb_lock);
	jb_r = jb_w = jb_n = 0;
	pthread_mutex_unlock(&jb_lock);
}

static int as_fd = -1;              /* connected AudioSocket */
static pthread_mutex_t as_wlock = PTHREAD_MUTEX_INITIALIZER;

/* one send() per message: Asterisk's res_audiosocket reads the payload with
   a single read() and drops the call when it gets only part of it */
static int as_send(int fd, int kind, const void *p, int len)
{
	unsigned char m[3 + 1024];
	int ok;
	if (len < 0 || len > 1024) return -1;
	m[0] = (unsigned char)kind; m[1] = (unsigned char)(len >> 8); m[2] = (unsigned char)len;
	if (len) memcpy(m + 3, p, len);
	pthread_mutex_lock(&as_wlock);
	ok = send(fd, m, 3 + len, MSG_NOSIGNAL) == 3 + len;
	pthread_mutex_unlock(&as_wlock);
	return ok ? 0 : -1;
}

/* ---------------------------------------------------------------- echo canceller
   The 2-wire line returns part of what we play to the earpiece back into
   the mouthpiece (hybrid echo), so the far end hears itself. libspeexdsp's
   echo canceller (MDF) plus its residual echo suppressor remove it at
   8 kHz. Loaded with dlopen: no headers needed, and without the library
   (or with -E 0) the bridge runs as before. */
#define AEC_FRAME (PERIOD / 2)       /* 20 ms at 8 kHz */
#define AEC_TAIL  2048               /* 256 ms: hybrid + our playback queue */
static int opt_aec = 1;
static struct {
	void *(*echo_init)(int, int);
	void (*echo_cancel)(void *, const int16_t *, const int16_t *, int16_t *);
	int (*echo_ctl)(void *, int, void *);
	void (*echo_free)(void *);
	void *(*pp_init)(int, int);
	int (*pp_ctl)(void *, int, void *);
	int (*pp_run)(void *, int16_t *);
	void (*pp_free)(void *);
} spx;
static int spx_load(void)
{
	static int state;                 /* 0 untried, 1 ok, -1 missing */
	void *h;
	if (state) return state > 0;
	state = -1;
	h = dlopen("libspeexdsp.so.1", RTLD_NOW);
	if (!h) { logm(LOG_WARNING, "echo canceller off: %s", dlerror()); return 0; }
	spx.echo_init = dlsym(h, "speex_echo_state_init");
	spx.echo_cancel = dlsym(h, "speex_echo_cancellation");
	spx.echo_ctl = dlsym(h, "speex_echo_ctl");
	spx.echo_free = dlsym(h, "speex_echo_state_destroy");
	spx.pp_init = dlsym(h, "speex_preprocess_state_init");
	spx.pp_ctl = dlsym(h, "speex_preprocess_ctl");
	spx.pp_run = dlsym(h, "speex_preprocess_run");
	spx.pp_free = dlsym(h, "speex_preprocess_state_destroy");
	if (!spx.echo_init || !spx.echo_cancel || !spx.echo_ctl || !spx.echo_free ||
	    !spx.pp_init || !spx.pp_ctl || !spx.pp_run || !spx.pp_free) {
		logm(LOG_WARNING, "echo canceller off: libspeexdsp lacks symbols"); return 0;
	}
	state = 1;
	return 1;
}

/* ---------------------------------------------------------------- earpiece AGC
   Quiet far-end speech (a whisper on a mobile) is hard to hear on the
   analog phone, and the SLIC's own earpiece gain stops at 0 dB. A slow
   automatic gain on the earpiece signal lifts quiet speech up to +20 dB,
   never boosts what is below a noise gate (pauses, line hiss), cuts at
   once when speech gets loud, and ends in a soft limiter so it never
   clips. Off with -G 0. */
static int opt_agc = 1;
#define AGC_TARGET 4000.0f           /* ~ -18 dBFS RMS */
#define AGC_GATE    120.0f           /* below: silence, gain is held */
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
		float g = g0 + (g1 - g0) * i / n;
		float v = x[i] * g;
		/* soft knee above 24000, hard ceiling at 32767 */
		if (v > 24000.0f) v = 24000.0f + (v - 24000.0f) * 0.25f;
		else if (v < -24000.0f) v = -24000.0f + (v + 24000.0f) * 0.25f;
		if (v > 32767.0f) v = 32767.0f;
		if (v < -32768.0f) v = -32768.0f;
		x[i] = (int16_t)v;
	}
}

/* ---------------------------------------------------------------- audio thread */
static volatile int audio_run;
static pthread_t audio_th;

static void *audio_loop(void *arg)
{
	int pfd, cfd;
	int16_t cap[PERIOD * 2], play[PERIOD * 2], down[PERIOD / 2], in8[PERIOD / 2 + 1];
	int16_t ref[AEC_FRAME], clean[AEC_FRAME];
	static int16_t last;
	int i, shifted = 0;
	long shift_score = 0;
	void *aec = NULL, *pp = NULL;
	(void)arg;

	memset(ref, 0, sizeof(ref));
	agc_gain = 1.0f;                  /* every call starts flat */
	if (opt_aec && spx_load()) {
		int rate = 8000, on = 1, sup = -45, sup_act = -15, ns = -15;
		aec = spx.echo_init(AEC_FRAME, AEC_TAIL);
		pp = aec ? spx.pp_init(AEC_FRAME, rate) : NULL;
		if (aec && pp) {
			spx.echo_ctl(aec, 24 /* SPEEX_ECHO_SET_SAMPLING_RATE */, &rate);
			spx.pp_ctl(pp, 24 /* SPEEX_PREPROCESS_SET_ECHO_STATE */, aec);
			spx.pp_ctl(pp, 20 /* SET_ECHO_SUPPRESS (dB) */, &sup);
			spx.pp_ctl(pp, 22 /* SET_ECHO_SUPPRESS_ACTIVE (dB) */, &sup_act);
			spx.pp_ctl(pp, 0 /* SET_DENOISE */, &on);
			spx.pp_ctl(pp, 18 /* SET_NOISE_SUPPRESS (dB) */, &ns);
			logm(LOG_INFO, "echo canceller on (%d ms tail)", AEC_TAIL / 8);
		} else {
			if (pp) spx.pp_free(pp);
			if (aec) spx.echo_free(aec);
			aec = pp = NULL;
		}
	}

	FILE *dump = getenv("SIPGW_FXS_DUMP") ? fopen(getenv("SIPGW_FXS_DUMP"), "wb") : NULL;

	mixer(1);
	pfd = pcm_open(PLAY_DEV, 1);
	cfd = pcm_open(CAP_DEV, 0);
	if (pfd < 0 || cfd < 0) goto out;
	memset(play, 0, sizeof(play));
	for (i = 0; i < 2; i++) {            /* prefill 40 ms, our own zeros */
		struct snd_xferi x = { 0, play, PERIOD };
		if (ioctl(pfd, SNDRV_PCM_IOCTL_WRITEI_FRAMES, &x) < 0) break;
	}
	ioctl(cfd, SNDRV_PCM_IOCTL_START);
	while (audio_run) {
		struct snd_xferi x = { 0, cap, PERIOD };
		if (ioctl(cfd, SNDRV_PCM_IOCTL_READI_FRAMES, &x) < 0) {
			if (errno == EPIPE) { ioctl(cfd, SNDRV_PCM_IOCTL_PREPARE); ioctl(cfd, SNDRV_PCM_IOCTL_START); continue; }
			logm(LOG_ERR, "capture: %s", strerror(errno)); break;
		}
		/* The ETDM capture sometimes comes one bit clock late: every sample
		   is the real one shifted right by one, with a stray top bit. Pick
		   the reading that gives the smoother signal (speech is low-pass,
		   the stray bit is not); decided with a slow average. */
		{
			long draw = 0, dsh = 0;
			int16_t pr = cap[0], ps = (int16_t)((uint16_t)cap[0] << 1);
			for (i = 1; i < PERIOD; i++) {
				int16_t r = cap[2 * i], h = (int16_t)((uint16_t)cap[2 * i] << 1);
				draw += labs((long)r - pr); dsh += labs((long)h - ps);
				pr = r; ps = h;
			}
			shift_score = shift_score * 15 / 16 + (draw > dsh * 4 ? 64 : dsh > draw * 4 ? -64 : 0);
			if (!shifted && shift_score > 512) { shifted = 1; logm(LOG_INFO, "capture is 1 bit late, correcting"); }
			else if (shifted && shift_score < -512) { shifted = 0; logm(LOG_INFO, "capture aligned"); }
		}
		/* mouthpiece: left channel, 16 -> 8 kHz (average of pairs) */
		for (i = 0; i < PERIOD / 2; i++) {
			int a = cap[4 * i], b = cap[4 * i + 2];
			if (shifted) { a = (int16_t)((uint16_t)a << 1); b = (int16_t)((uint16_t)b << 1); }
			down[i] = (int16_t)((a + b) / 2);
		}
		/* remove the echo of what went to the earpiece (ref = the frame
		   written last round, still ahead of its echo: causal) */
		if (aec) {
			spx.echo_cancel(aec, down, ref, clean);
			spx.pp_run(pp, clean);
			memcpy(down, clean, sizeof(down));
		}
		if (as_fd >= 0) as_send(as_fd, AS_AUDIO, down, sizeof(down));
		if (dump) fwrite(cap, 4, PERIOD, dump);   /* raw 16 kHz stereo, debugging */

		/* earpiece: 8 -> 16 kHz (linear), both channels */
		in8[0] = last;
		jb_get(in8 + 1, PERIOD / 2);
		if (opt_agc) agc_run(in8 + 1, PERIOD / 2);
		for (i = 0; i < PERIOD / 2; i++) {
			int16_t a = in8[i], b = in8[i + 1];
			int16_t m = (int16_t)(((int)a + b) / 2);
			play[4 * i] = play[4 * i + 1] = m;
			play[4 * i + 2] = play[4 * i + 3] = b;
		}
		last = in8[PERIOD / 2];
		memcpy(ref, in8 + 1, sizeof(ref));
		x.buf = play; x.frames = PERIOD;
		if (ioctl(pfd, SNDRV_PCM_IOCTL_WRITEI_FRAMES, &x) < 0) {
			if (errno == EPIPE) { ioctl(pfd, SNDRV_PCM_IOCTL_PREPARE); continue; }
			logm(LOG_ERR, "playback: %s", strerror(errno)); break;
		}
	}
out:
	if (pp) spx.pp_free(pp);
	if (aec) spx.echo_free(aec);
	if (dump) fclose(dump);
	pcm_close(pfd);
	pcm_close(cfd);
	mixer(0);
	return NULL;
}

static void audio_start(void)
{
	if (audio_run) return;
	jb_reset();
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
static char ami_buf[16384];
static int ami_len;
static int64_t ami_retry;
static unsigned ami_seq;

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
	logm(LOG_DEBUG, "AMI > %s", strncmp(b, "Action: Login", 13) ? b : "Action: Login (secret not shown)");
	return send(ami_fd, b, n, MSG_NOSIGNAL) == n ? 0 : -1;
}

static void ami_close(void)
{
	if (ami_fd >= 0) close(ami_fd);
	ami_fd = -1;
	ami_len = 0;
	ami_retry = now_ms() + 3000;
}

static void ami_connect(void)
{
	struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons(5038) };
	a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	ami_fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
	if (ami_fd < 0 || connect(ami_fd, (void *)&a, sizeof(a)) < 0) { ami_close(); return; }
	ami_cmd("Action: Login\r\nUsername: %s\r\nSecret: %s\r\nEvents: call,user\r\n",
		opt_ami_user, opt_ami_secret ? opt_ami_secret : "");
	logm(LOG_INFO, "AMI connected");
	if (opt_mbox) ami_cmd("Action: MailboxCount\r\nActionID: mwi\r\nMailbox: %s\r\n", opt_mbox);
}

static const char *hdr(const char *msg, const char *key, char *out, size_t sz)
{
	size_t kl = strlen(key);
	const char *p = msg;
	while (p && *p) {
		if (!strncasecmp(p, key, kl) && p[kl] == ':') {
			const char *v = p + kl + 1, *e;
			while (*v == ' ') v++;
			e = strpbrk(v, "\r\n");
			if (!e) e = v + strlen(v);
			if ((size_t)(e - v) >= sz) e = v + sz - 1;
			memcpy(out, v, e - v);
			out[e - v] = 0;
			return out;
		}
		p = strchr(p, '\n');
		if (p) p++;
	}
	return NULL;
}

/* ---------------------------------------------------------------- state machine */
enum st { IDLE, RINGING, DIALTONE, DIALING, CALLING, TALK, BUSY, SIM_RING, SIM_TALK, SIM_DIAL };
static const char *stname[] = { "idle", "ringing", "dialtone", "dialing", "calling", "talk", "busy", "sim-ringing", "sim-talk", "sim-dialing" };
static enum st st = IDLE;
static int offhook;
static char in_chan[160];           /* Local;2 channel ringing us */
static char out_chan[160];          /* Local;1 channel of our outgoing call (runs AudioSocket) */
static char digits[64];
static int64_t digit_deadline, ring_deadline;
static char uuid[37];
static char orig_id[32];
static int listen_fd = -1;

/* Caller ID for the analog phone. The library sends it between the first and
   second ring; MDMF also carries the router's date and time, which most
   DECT/analog phones (Gigaset included) use to set their clock.
   Number: digits, '+', '*', '#' only. Name (max 15 chars, plain ASCII): the
   caller's name when the provider sends one, else the provider label. */
static void caller_id(const char *num, const char *name, const char *via)
{
	char n[24], nm[16];
	const char *src;
	int i, j;

	for (i = j = 0; num[i] && j < (int)sizeof(n) - 1; i++)
		if ((num[i] >= '0' && num[i] <= '9') || strchr("+*#", num[i])) n[j++] = num[i];
	n[j] = 0;
	src = (name[0] && strcmp(name, num) && strcasecmp(name, "unknown")) ? name : via;
	for (i = j = 0; src[i] && j < (int)sizeof(nm) - 1; i++)
		if (src[i] >= 0x20 && src[i] < 0x7f) nm[j++] = src[i];
	nm[j] = 0;
	if (!n[0] && !nm[0]) return;
	if (slic_set_cid(opt_cid, n[0] ? n : "P", nm) != 0)
		logm(LOG_WARNING, "caller ID failed");
	else
		logm(LOG_INFO, "caller ID: %s / %s", n, nm);
}

static void set_state(enum st n)
{
	FILE *f;
	if (n != st) logm(LOG_INFO, "state %s -> %s", stname[st], stname[n]);
	st = n;
	/* for LuCI (luci.sipgw status) */
	if ((f = fopen("/tmp/sipgw-fxs.state.tmp", "w"))) {
		fprintf(f, "%s\n", stname[st]);
		fclose(f);
		rename("/tmp/sipgw-fxs.state.tmp", "/tmp/sipgw-fxs.state");
	}
}

static void new_uuid(void)
{
	unsigned char r[16];
	int f = open("/dev/urandom", O_RDONLY | O_CLOEXEC), i;
	if (f < 0 || read(f, r, 16) != 16) for (i = 0; i < 16; i++) r[i] = (unsigned char)(rand() ^ now_ms());
	if (f >= 0) close(f);
	r[6] = (r[6] & 0x0f) | 0x40; r[8] = (r[8] & 0x3f) | 0x80;
	snprintf(uuid, sizeof(uuid), "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
		r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], r[12], r[13], r[14], r[15]);
}

static void call_end(void)
{
	audio_stop();
	if (as_fd >= 0) { as_send(as_fd, AS_HANGUP, NULL, 0); close(as_fd); as_fd = -1; }
	in_chan[0] = 0;
	out_chan[0] = 0;
	orig_id[0] = 0;
}

static void go_idle_or_busy(void)
{
	call_end();
	ring(0);
	if (offhook) { tone(TONE_BUSY); set_state(BUSY); }
	else { tone(0); set_state(IDLE); }
}

static int sim_dial(const char *num);
static void place_call(void)
{
	if (!digits[0]) { go_idle_or_busy(); return; }
	/* with SIM calls on, numbers go out on the SIM as dialled (8908...,
	   +7908..., 00...); short numbers (extensions) and * codes stay on
	   Asterisk */
	if (opt_sim && digits[0] != '*' && strlen(digits) > 4) {
		if (sim_dial(digits) == 0) return;
		go_idle_or_busy();
		return;
	}
	new_uuid();
	snprintf(orig_id, sizeof(orig_id), "fxs%u", ++ami_seq);
	tone(TONE_RINGBACK);
	set_state(CALLING);
	logm(LOG_INFO, "dialing %s", digits);
	if (ami_cmd("Action: Originate\r\nActionID: %s\r\nChannel: Local/%s@sipgw-fxs-out\r\n"
		    "Application: AudioSocket\r\nData: %s,127.0.0.1:%d\r\nTimeout: 120000\r\nAsync: true\r\n"
		    "Variable: FXS_EXT=%s\r\n",
		    orig_id, digits, uuid, opt_port, opt_ext) < 0)
		go_idle_or_busy();
}

/* ---------------------------------------------------------------- SIM calls
   A thread polls the modem's call list (AT+CLCC through mipc_wan_cli, the
   only interface that sees VoLTE calls without the vendor voice client)
   and reports changes through simpipe; answer / hang-up commands are run
   by the same thread so the main loop never waits for the modem. */
enum { SIM_NONE, SIM_INCOMING, SIM_ACTIVE, SIM_OTHER, SIM_OUTGOING };
static int simpipe[2] = { -1, -1 };
static pthread_mutex_t sim_lock = PTHREAD_MUTEX_INITIALIZER;
static char sim_cmd[80];              /* pending AT command for the thread */
static char sim_num[40];              /* number of the incoming SIM call */

static int sim_at(const char *at, char *out, size_t sz)
{
	char cmd[160], line[256];
	FILE *f;
	size_t n = 0;
	/* system tools, not the stock libs on LD_LIBRARY_PATH */
	snprintf(cmd, sizeof(cmd), "export LD_LIBRARY_PATH=; mipc_wan_cli --at_cmd_old '%s' 2>&1", at);
	if (!(f = popen(cmd, "r"))) return -1;
	if (out && sz) out[0] = 0;
	while (fgets(line, sizeof(line), f))
		if (out && n + strlen(line) < sz) { strcpy(out + n, line); n += strlen(line); }
	return pclose(f);
}

/* Voice path modem <-> SLIC: the stock "speech on" (amixer -D mtk_phonecall
   cset numid=1 1) is audio_ctrl_service_speech_on() in the stock interface
   library; audio-ctrl-service then tells the modem and switches the AFE
   (PCM_2 <-> ETDM). The SLIC library already turns speech on at init (it
   needs the PCM clock) and the service ignores a repeated "on", so for a
   SIM call it is cycled off -> on; afterwards it stays on, as after init. */
static int (*speech_fn)(int);
static void speech_cycle(void)
{
	static int tried;
	int r0, r1;
	if (!tried) {
		void *h = dlopen("libaudio-ctrl-service-interface.so", RTLD_NOW);
		tried = 1;
		if (h) speech_fn = (int (*)(int))dlsym(h, "audio_ctrl_service_speech_on");
		if (!speech_fn) logm(LOG_ERR, "speech: %s", dlerror());
	}
	if (!speech_fn) return;
	r0 = speech_fn(0);
	usleep(100000);
	r1 = speech_fn(1);
	logm(LOG_INFO, "speech restarted for the SIM call: %d/%d", r0, r1);
}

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
				else if (dir == 0 && (stat == 2 || stat == 3)) ev = SIM_OUTGOING;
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

static int64_t sim_dial_deadline;
static int sim_dial_seen;
static int sim_dial(const char *num)
{
	char at[80];
	int i;
	if (strlen(num) > 40) return -1;
	for (i = 0; num[i]; i++)
		if (!((num[i] >= '0' && num[i] <= '9') || num[i] == '+' || num[i] == '*' || num[i] == '#')) return -1;
	snprintf(at, sizeof(at), "ATD%s;", num);
	logm(LOG_INFO, "dialing %s on the SIM", num);
	tone(TONE_RINGBACK);
	sim_dial_seen = 0;
	sim_dial_deadline = now_ms() + 20000;   /* the modem must show the call by then */
	set_state(SIM_DIAL);
	sim_request(at);
	return 0;
}

static void on_sim(int ev)
{
	char num[40];
	pthread_mutex_lock(&sim_lock);
	snprintf(num, sizeof(num), "%s", sim_num);
	pthread_mutex_unlock(&sim_lock);
	logm(LOG_INFO, "SIM call: %s", ev == SIM_INCOMING ? "incoming" : ev == SIM_ACTIVE ? "active" : ev == SIM_NONE ? "none" : "other");
	switch (ev) {
	case SIM_INCOMING:
		if (st == IDLE && !offhook) {
			caller_id(num, "", "SIM");
			ring(1);
			ring_deadline = now_ms() + 120000;
			set_state(SIM_RING);
		}
		break;
	case SIM_OUTGOING:
		if (st == SIM_DIAL) sim_dial_seen = 1;
		break;
	case SIM_ACTIVE:
		if (st == SIM_DIAL) { tone(0); set_state(SIM_TALK); }
		if (st == SIM_RING) { ring(0); set_state(SIM_TALK); }
		if (st == SIM_TALK) speech_cycle();
		break;
	case SIM_NONE:
		if (st == SIM_RING) { ring(0); set_state(IDLE); }
		else if (st == SIM_DIAL && sim_dial_seen) { tone(TONE_BUSY); set_state(BUSY); }
		else if (st == SIM_TALK) { if (offhook) { tone(TONE_BUSY); set_state(BUSY); } else set_state(IDLE); }
		break;
	}
}

static int mwi_want = -1, mwi_sent = -1;  /* new voicemail: 1, none: 0, unknown: -1 */
static int64_t settle_until;          /* init reports a spurious off-hook */
static int64_t stutter_until, stutter_next;   /* stutter dial tone = new voicemail */

static void on_slic(int type, unsigned char d)
{
	char c;
	if (now_ms() < settle_until) {
		logm(LOG_DEBUG, "ignored event %d during line start-up", type);
		return;
	}
	switch (type) {
	case EV_OFFHOOK:
		offhook = 1;
		logm(LOG_INFO, "off-hook");
		if (st == SIM_RING) {
			ring(0);
			tone(0);
			sim_request("ATA");
			set_state(SIM_TALK);
		} else if (st == RINGING && in_chan[0]) {
			ring(0);
			new_uuid();
			ami_cmd("Action: Setvar\r\nChannel: %s\r\nVariable: FXS_UUID\r\nValue: %s\r\n", in_chan, uuid);
			ami_cmd("Action: Redirect\r\nChannel: %s\r\nContext: sipgw-fxs-in\r\nExten: answer\r\nPriority: 1\r\n", in_chan);
			set_state(CALLING);          /* until AudioSocket connects */
		} else if (st == IDLE) {
			digits[0] = 0;
			tone(TONE_DIAL);
			digit_deadline = now_ms() + 15000;   /* nothing dialled: busy */
			if (mwi_want > 0) { stutter_until = now_ms() + 2000; stutter_next = now_ms() + 100; }
			set_state(DIALTONE);
		}
		break;
	case EV_ONHOOK:
		offhook = 0;
		logm(LOG_INFO, "on-hook");
		if (st == CALLING && orig_id[0])      /* outgoing, not answered yet */
			ami_cmd("Action: Hangup\r\nChannel: /^Local\\/%s@sipgw-fxs-out-.*;1$/\r\n", digits);
		else if (st == CALLING && in_chan[0]) /* incoming, answer in progress */
			ami_cmd("Action: Hangup\r\nChannel: %s\r\n", in_chan);
		if (st == SIM_TALK || st == SIM_DIAL) sim_request("AT+CHUP");
		if (st != RINGING && st != SIM_RING) { call_end(); tone(0); ring(0); set_state(IDLE); }
		break;
	case EV_DTMF:
		c = dtmf_char(d);
		logm(LOG_INFO, "dtmf %c (%u)", c ? c : '?', d);
		if (!c) break;
		if (st == DIALTONE || st == DIALING) {
			tone(0);
			if (c == '#') { place_call(); break; }
			if (strlen(digits) < sizeof(digits) - 1) { size_t l = strlen(digits); digits[l] = c; digits[l + 1] = 0; }
			digit_deadline = now_ms() + opt_digit_timeout * 1000;
			set_state(DIALING);
		} else if (st == SIM_TALK) {
			char at[16];
			snprintf(at, sizeof(at), "AT+VTS=%c", c);   /* IVR menus on the SIM call */
			sim_request(at);
		} else if (st == TALK) {
			/* AudioSocket in Asterisk 20 ignores DTMF from the client: send the
			   digit into the AudioSocket channel, Asterisk passes it to the
			   other side (voicemail menu, provider IVR) */
			const char *ch = out_chan[0] ? out_chan : in_chan;
			if (ch[0]) ami_cmd("Action: PlayDTMF\r\nChannel: %s\r\nDigit: %c\r\nDuration: 120\r\n", ch, c);
		}
		break;
	case EV_FLASH:
		logm(LOG_INFO, "flash");
		break;
	}
}

/* Message waiting lamp (FSK VMWI). Sent only while the line is idle and
   the handset is down; a change during a call waits for the next idle. */
static void mwi_apply(void)
{
	if (!opt_lamp || mwi_want < 0 || mwi_want == mwi_sent || st != IDLE || offhook) return;
	if (slic_set_cid(mwi_want ? 3 : 4, "", "") != 0) {
		logm(LOG_WARNING, "message lamp %s failed", mwi_want ? "on" : "off");
		mwi_sent = mwi_want;          /* do not retry in a loop */
		return;
	}
	mwi_sent = mwi_want;
	logm(LOG_INFO, "message lamp %s", mwi_want ? "on" : "off");
}

static void on_ami_msg(char *m)
{
	char ev[64], v[200], v2[200];
	if (!hdr(m, "Event", ev, sizeof(ev))) {
		if (hdr(m, "ActionID", v, sizeof(v)) && !strcmp(v, "mwi") && hdr(m, "NewMessages", v2, sizeof(v2))) {
			mwi_want = atoi(v2) > 0;
			mwi_apply();
			return;
		}
		if (hdr(m, "Response", v, sizeof(v)) && strcmp(v, "Success") && hdr(m, "Message", v2, sizeof(v2)))
			logm(LOG_WARNING, "AMI: %s %s", v, v2);
		return;
	}
	if (!strcmp(ev, "MessageWaiting") && opt_mbox && hdr(m, "Mailbox", v, sizeof(v)) && !strcmp(v, opt_mbox)) {
		if (hdr(m, "New", v2, sizeof(v2))) mwi_want = atoi(v2) > 0;
		else if (hdr(m, "Waiting", v2, sizeof(v2))) mwi_want = !strcmp(v2, "1") || !strcasecmp(v2, "yes");
		mwi_apply();
		return;
	}
	if (!strcmp(ev, "UserEvent") && hdr(m, "UserEvent", v, sizeof(v)) && !strcmp(v, "FxsRing")) {
		char chan[160] = "", num[64] = "", name[64] = "", via[64] = "";
		static char rpat[16];
		hdr(m, "Chan", chan, sizeof(chan));
		hdr(m, "Num", num, sizeof(num));
		hdr(m, "CName", name, sizeof(name));
		hdr(m, "Via", via, sizeof(via));
		rpat[0] = 0;
		hdr(m, "Ring", rpat, sizeof(rpat));
		if (st != IDLE || offhook || !chan[0]) {
			logm(LOG_INFO, "incoming while busy (%s)", stname[st]);
			ami_cmd("Action: Hangup\r\nChannel: %s\r\nCause: 17\r\n", chan);
			return;
		}
		snprintf(in_chan, sizeof(in_chan), "%s", chan);
		logm(LOG_INFO, "incoming call from %s %s", num, name);
		if (opt_cid >= 0) caller_id(num, name, via);
		ring_want = rpat;
		ring(1);
		ring_want = "";
		ring_deadline = now_ms() + 125000;
		set_state(RINGING);
	} else if (!strcmp(ev, "Hangup") && hdr(m, "Channel", v, sizeof(v))) {
		if (in_chan[0] && !strcmp(v, in_chan) && (st == RINGING || st == CALLING)) {
			logm(LOG_INFO, "caller hung up");
			go_idle_or_busy();
		}
	} else if (!strcmp(ev, "OriginateResponse") && hdr(m, "ActionID", v, sizeof(v)) && !strcmp(v, orig_id)) {
		hdr(m, "Response", v2, sizeof(v2));
		if (!strcmp(v2, "Success")) hdr(m, "Channel", out_chan, sizeof(out_chan));
		if (strcmp(v2, "Success") && st == CALLING) {
			logm(LOG_INFO, "call failed: %s", v2);
			go_idle_or_busy();
		}
	}
}

static void ami_read(void)
{
	char *p, *e;
	ssize_t n = recv(ami_fd, ami_buf + ami_len, sizeof(ami_buf) - 1 - ami_len, 0);
	if (n <= 0) { logm(LOG_WARNING, "AMI disconnected"); ami_close(); return; }
	ami_len += n;
	ami_buf[ami_len] = 0;
	p = ami_buf;
	while ((e = strstr(p, "\r\n\r\n"))) {
		*e = 0;
		logm(LOG_DEBUG, "AMI < %s", p);
		on_ami_msg(p);
		p = e + 4;
	}
	ami_len -= p - ami_buf;
	memmove(ami_buf, p, ami_len);
	if (ami_len >= (int)sizeof(ami_buf) - 1) ami_len = 0;
}

/* AudioSocket: one connection per call */
static unsigned char as_buf[4096];
static int as_len;

static void as_accept(void)
{
	int fd = accept4(listen_fd, NULL, NULL, SOCK_CLOEXEC), one = 1;
	if (fd < 0) return;
	if (as_fd >= 0 || (st != CALLING)) {
		logm(LOG_WARNING, "unexpected AudioSocket connection in state %s", stname[st]);
		close(fd);
		return;
	}
	setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
	as_fd = fd;
	as_len = 0;
	tone(0);
	if (!offhook) { go_idle_or_busy(); return; }
	set_state(TALK);
	audio_start();
}

static void as_read(void)
{
	ssize_t n = recv(as_fd, as_buf + as_len, sizeof(as_buf) - as_len, 0);
	int off = 0;
	if (n <= 0) { logm(LOG_INFO, "far end hung up"); go_idle_or_busy(); return; }
	as_len += n;
	while (as_len - off >= 3) {
		int kind = as_buf[off], len = (as_buf[off + 1] << 8) | as_buf[off + 2];
		if (as_len - off < 3 + len) break;
		if (kind == AS_AUDIO) jb_put((int16_t *)(as_buf + off + 3), len / 2);
		else if (kind == AS_HANGUP || kind == AS_ERROR) { logm(LOG_INFO, "AudioSocket closed by Asterisk"); go_idle_or_busy(); return; }
		off += 3 + len;
	}
	memmove(as_buf, as_buf + off, as_len - off);
	as_len -= off;
}

/* quit: declared at the top (the SIM thread reads it) */
static void on_sig(int s) { (void)s; quit = 1; }

int main(int argc, char **argv)
{
	int c, one = 1;
	struct sockaddr_in a = { .sin_family = AF_INET };

	while ((c = getopt(argc, argv, "e:u:p:c:t:l:C:m:LdE:G:S")) != -1) {
		switch (c) {
		case 'e': opt_ext = optarg; break;
		case 'u': opt_ami_user = optarg; break;
		case 'p': opt_port = atoi(optarg); break;
		case 'c': opt_country = atoi(optarg); break;
		case 't': opt_digit_timeout = atoi(optarg); break;
		case 'l': opt_lib = optarg; break;
		case 'C': opt_cid = atoi(optarg); break;
		case 'm': opt_mbox = optarg; break;
		case 'L': opt_lamp = 1; break;
		case 'd': opt_debug = 1; break;
		case 'E': opt_aec = atoi(optarg); break;
		case 'G': opt_agc = atoi(optarg); break;
		case 'S': opt_sim = 1; break;
		default:
			fprintf(stderr, "usage: sipgw-fxs [-e ext] [-u ami_user] [-p port] [-c mcc] [-t digit_s] [-l lib] [-C cid_type] [-m mailbox [-L]] [-E 0|1] [-G 0|1] [-S] [-d]\n"
				"AMI secret is read from $SIPGW_FXS_SECRET\n");
			return 2;
		}
	}
	opt_ami_secret = getenv("SIPGW_FXS_SECRET");
	if (opt_digit_timeout < 1 || opt_digit_timeout > 30) opt_digit_timeout = 4;
	openlog("sipgw-fxs", LOG_PID, LOG_DAEMON);
	signal(SIGPIPE, SIG_IGN);

	if (pipe2(evpipe, O_CLOEXEC | O_NONBLOCK) < 0) return 1;
	if (pipe2(simpipe, O_CLOEXEC | O_NONBLOCK) < 0) return 1;
	if (slic_load() < 0) return 1;
	/* ql_slic_init() blocks for ever when the stock voice daemons are not up
	   yet (speech_daemon fails while the modem boots): give up after 40 s
	   and let procd start us again */
	alarm(40);
	if ((c = slic_init(SLIC_TYPE_DXS101, opt_country)) != 0) { logm(LOG_ERR, "SLIC init failed: %d", c); return 1; }
	alarm(0);
	if (slic_set_event_cb(slic_cb) != 0) { logm(LOG_ERR, "SLIC event callback failed"); slic_deinit(); return 1; }
	/* after the library: it installs its own SIGTERM handler that ignores it */
	signal(SIGTERM, on_sig);
	signal(SIGINT, on_sig);

	listen_fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
	setsockopt(listen_fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
	a.sin_port = htons(opt_port);
	a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	if (bind(listen_fd, (void *)&a, sizeof(a)) < 0 || listen(listen_fd, 2) < 0) {
		logm(LOG_ERR, "listen 127.0.0.1:%d: %s", opt_port, strerror(errno));
		slic_deinit();
		return 1;
	}
	settle_until = now_ms() + 3000;
	st = BUSY; set_state(IDLE);          /* writes the state file */
	logm(LOG_INFO, "ready: extension %s, AudioSocket 127.0.0.1:%d%s", opt_ext, opt_port, opt_sim ? ", SIM calls on" : "");
	if (opt_sim) {
		pthread_t th;
		if (pthread_create(&th, NULL, sim_loop, NULL) == 0) pthread_detach(th);
		else logm(LOG_ERR, "SIM thread");
	}

	while (!quit) {
		struct pollfd p[5];
		int n = 0, ip = -1, ia = -1, is = -1, il, ism;
		int64_t t = now_ms(), wait = 1000;

		if (ami_fd < 0 && t >= ami_retry) ami_connect();
		p[n].fd = evpipe[0]; p[n].events = POLLIN; n++;
		il = n; p[n].fd = listen_fd; p[n].events = POLLIN; n++;
		ism = n; p[n].fd = simpipe[0]; p[n].events = POLLIN; n++;
		if (ami_fd >= 0) { ia = n; p[n].fd = ami_fd; p[n].events = POLLIN; n++; }
		if (as_fd >= 0) { is = n; p[n].fd = as_fd; p[n].events = POLLIN; n++; }
		ip = 0;
		if ((st == DIALTONE || st == DIALING) && digit_deadline - t < wait) wait = digit_deadline - t;
		if (st == DIALTONE && stutter_until && stutter_next - t < wait) wait = stutter_next - t;
		if (wait < 0) wait = 0;
		poll(p, n, (int)wait);

		if (p[ip].revents & POLLIN) {
			unsigned char m[2];
			while (read(evpipe[0], m, 2) == 2) on_slic(m[0], m[1]);
		}
		if (p[il].revents & POLLIN) as_accept();
		if (p[ism].revents & POLLIN) {
			unsigned char m;
			while (read(simpipe[0], &m, 1) == 1) on_sim(m);
		}
		if (ia >= 0 && ami_fd >= 0 && p[ia].revents & (POLLIN | POLLHUP | POLLERR)) ami_read();
		if (is >= 0 && as_fd >= 0 && p[is].revents & (POLLIN | POLLHUP | POLLERR)) as_read();

		t = now_ms();
		if ((st == DIALTONE || st == DIALING) && t >= digit_deadline) {
			if (st == DIALING) place_call();
			else { tone(TONE_BUSY); set_state(BUSY); }
		}
		if ((st == RINGING || st == SIM_RING) && t >= ring_deadline) go_idle_or_busy();
		if (st == SIM_DIAL && !sim_dial_seen && t >= sim_dial_deadline) {
			logm(LOG_WARNING, "SIM call did not start");
			sim_request("AT+CHUP");
			go_idle_or_busy();
		}
		if (stutter_until && (st != DIALTONE || digits[0])) stutter_until = 0;
		if (stutter_until && st == DIALTONE && t >= stutter_next) {
			if (t >= stutter_until) { tone(TONE_DIAL); stutter_until = 0; }
			else { tone(cur_tone ? 0 : TONE_DIAL); stutter_next = t + 100; }
		}
		mwi_apply();
	}
	call_end();
	tone(0);
	ring(0);
	/* no slic_deinit(): it hangs in the vendor library, and a fresh
	   ql_slic_init() in the next process works without it (as with the
	   stock sample_slic, which is always killed) */
	logm(LOG_INFO, "stopped");
	_exit(0);
}
