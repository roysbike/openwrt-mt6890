/*
 * pcmtest - minimal raw-ioctl ALSA player/recorder for the MT6890 AFE.
 * The vendor kernel crashes when ALSA fills the SRAM DMA buffer with
 * silence (alsa-lib's drain sets silence_size) and when /proc status is
 * read, so this tool never sets silence and stops with DROP.
 *   pcmtest play  <dev> <freq> <secs> [rate] [ch]
 *   pcmtest rec   <dev> <file> <secs> [rate] [ch]
 * Original work for the D-Link DWR-2000M fork. GPL-2.0-only.
 */
#include <fcntl.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>
#include <errno.h>
#include <sound/asound.h>

static void mask_set(struct snd_pcm_hw_params *p, int n, unsigned v)
{
	struct snd_mask *m = &p->masks[n - SNDRV_PCM_HW_PARAM_FIRST_MASK];
	memset(m, 0, sizeof(*m));
	m->bits[v >> 5] |= 1u << (v & 31);
}

static void iv_set(struct snd_pcm_hw_params *p, int n, unsigned min, unsigned max)
{
	struct snd_interval *i = &p->intervals[n - SNDRV_PCM_HW_PARAM_FIRST_INTERVAL];
	i->min = min; i->max = max; i->openmin = i->openmax = 0; i->integer = 1; i->empty = 0;
}

static int setup(int fd, unsigned rate, unsigned ch, unsigned period, unsigned periods, int play)
{
	struct snd_pcm_hw_params hw;
	struct snd_pcm_sw_params sw;
	int i;

	memset(&hw, 0, sizeof(hw));
	for (i = 0; i <= SNDRV_PCM_HW_PARAM_LAST_MASK - SNDRV_PCM_HW_PARAM_FIRST_MASK; i++)
		memset(&hw.masks[i], 0xff, sizeof(hw.masks[i]));
	for (i = 0; i <= SNDRV_PCM_HW_PARAM_LAST_INTERVAL - SNDRV_PCM_HW_PARAM_FIRST_INTERVAL; i++) {
		hw.intervals[i].min = 0; hw.intervals[i].max = ~0u;
	}
	hw.rmask = ~0u;
	mask_set(&hw, SNDRV_PCM_HW_PARAM_ACCESS, SNDRV_PCM_ACCESS_RW_INTERLEAVED);
	mask_set(&hw, SNDRV_PCM_HW_PARAM_FORMAT, SNDRV_PCM_FORMAT_S16_LE);
	mask_set(&hw, SNDRV_PCM_HW_PARAM_SUBFORMAT, SNDRV_PCM_SUBFORMAT_STD);
	iv_set(&hw, SNDRV_PCM_HW_PARAM_SAMPLE_BITS, 16, 16);
	iv_set(&hw, SNDRV_PCM_HW_PARAM_FRAME_BITS, 16 * ch, 16 * ch);
	iv_set(&hw, SNDRV_PCM_HW_PARAM_CHANNELS, ch, ch);
	iv_set(&hw, SNDRV_PCM_HW_PARAM_RATE, rate, rate);
	iv_set(&hw, SNDRV_PCM_HW_PARAM_PERIOD_SIZE, period, period);
	iv_set(&hw, SNDRV_PCM_HW_PARAM_PERIODS, periods, periods);
	if (ioctl(fd, SNDRV_PCM_IOCTL_HW_PARAMS, &hw) < 0) { perror("HW_PARAMS"); return -1; }

	memset(&sw, 0, sizeof(sw));
	sw.tstamp_mode = SNDRV_PCM_TSTAMP_NONE;
	sw.period_step = 1;
	sw.avail_min = period;
	sw.start_threshold = play ? period * 2 : 1;
	sw.stop_threshold = period * periods;
	sw.silence_threshold = 0;
	sw.silence_size = 0;
	sw.boundary = period * periods;
	while (sw.boundary * 2 <= 0x7fffffffUL - period * periods) sw.boundary *= 2;
	if (ioctl(fd, SNDRV_PCM_IOCTL_SW_PARAMS, &sw) < 0) { perror("SW_PARAMS"); return -1; }
	if (ioctl(fd, SNDRV_PCM_IOCTL_PREPARE) < 0) { perror("PREPARE"); return -1; }
	return 0;
}

int main(int argc, char **argv)
{
	unsigned rate, ch, period = 320, periods = 8;
	char path[64];
	int fd, play;
	long total, done = 0;

	if (argc < 5) { fprintf(stderr, "usage: pcmtest play|rec <dev> <freq|file> <secs> [rate] [ch]\n"); return 2; }
	play = !strcmp(argv[1], "play");
	rate = argc > 5 ? atoi(argv[5]) : 16000;
	ch = argc > 6 ? atoi(argv[6]) : (play ? 2 : 1);
	snprintf(path, sizeof(path), "/dev/snd/pcmC0D%s%c", argv[2], play ? 'p' : 'c');
	fd = open(path, O_RDWR);
	if (fd < 0) { perror(path); return 1; }
	if (setup(fd, rate, ch, period, periods, play)) { close(fd); return 1; }
	total = (long)atoi(argv[4]) * rate;

	if (play) {
		double f = atof(argv[3]), ph = 0;
		short buf[320 * 8];
		while (done < total) {
			struct snd_xferi x;
			unsigned i, c;
			for (i = 0; i < period; i++, ph += 2 * M_PI * f / rate)
				for (c = 0; c < ch; c++) buf[i * ch + c] = (short)(8000 * sin(ph));
			x.buf = buf; x.frames = period; x.result = 0;
			if (ioctl(fd, SNDRV_PCM_IOCTL_WRITEI_FRAMES, &x) < 0) {
				if (errno == EPIPE) { fprintf(stderr, "underrun\n"); ioctl(fd, SNDRV_PCM_IOCTL_PREPARE); continue; }
				perror("WRITEI"); break;
			}
			done += x.result;
		}
	} else {
		FILE *out = fopen(argv[3], "wb");
		short buf[320 * 8];
		long peak = 0;
		double sum = 0;
		if (!out) { perror(argv[3]); close(fd); return 1; }
		ioctl(fd, SNDRV_PCM_IOCTL_START);
		while (done < total) {
			struct snd_xferi x;
			long i;
			x.buf = buf; x.frames = period; x.result = 0;
			if (ioctl(fd, SNDRV_PCM_IOCTL_READI_FRAMES, &x) < 0) {
				if (errno == EPIPE) { fprintf(stderr, "overrun\n"); ioctl(fd, SNDRV_PCM_IOCTL_PREPARE); ioctl(fd, SNDRV_PCM_IOCTL_START); continue; }
				perror("READI"); break;
			}
			for (i = 0; i < x.result * (long)ch; i++) { long v = labs(buf[i]); if (v > peak) peak = v; sum += (double)buf[i] * buf[i]; }
			fwrite(buf, 2 * ch, x.result, out);
			done += x.result;
		}
		fclose(out);
		printf("frames %ld peak %ld rms %.0f\n", done, peak, done ? sqrt(sum / (done * ch)) : 0);
	}
	ioctl(fd, SNDRV_PCM_IOCTL_DROP);
	close(fd);
	return 0;
}
