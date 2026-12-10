// SPDX-License-Identifier: GPL-2.0-only
/*
 * G.722 encoder, 64 kbit/s (ITU-T G.722: transmit QMF, 6-bit lower band and
 * 2-bit higher band ADPCM). Written after the ITU-T algorithm description in
 * the structure of the widely used fixed-point implementation (Steve
 * Underwood's, public domain). 16 kHz 16-bit input, one byte per two samples.
 */
#ifndef G722ENC_H
#define G722ENC_H
#include <stdint.h>
#include <string.h>

struct g722_band { int s, sp, sz, r[3], a[3], ap[3], p[3], d[7], b[7], bp[7], sg[7], nb, det; };
struct g722_enc { int x[24]; struct g722_band band[2]; };

static int g722_sat(int amp) { return amp > 32767 ? 32767 : amp < -32768 ? -32768 : amp; }

static void g722_block4(struct g722_band *s, int d)
{
	int wd1, wd2, wd3, i;
	s->d[0] = d;                                  /* RECONS */
	s->r[0] = g722_sat(s->s + d);
	s->p[0] = g722_sat(s->sz + d);                /* PARREC */
	for (i = 0; i < 3; i++) s->sg[i] = s->p[i] >> 15;   /* UPPOL2 */
	wd1 = g722_sat(s->a[1] * 4);
	wd2 = (s->sg[0] == s->sg[1]) ? -wd1 : wd1;
	if (wd2 > 32767) wd2 = 32767;
	wd3 = (wd2 >> 7) + ((s->sg[0] == s->sg[2]) ? 128 : -128);
	wd3 += (s->a[2] * 32512) >> 15;
	if (wd3 > 12288) wd3 = 12288; else if (wd3 < -12288) wd3 = -12288;
	s->ap[2] = wd3;
	s->sg[0] = s->p[0] >> 15;                     /* UPPOL1 */
	s->sg[1] = s->p[1] >> 15;
	wd1 = (s->sg[0] == s->sg[1]) ? 192 : -192;
	wd2 = (s->a[1] * 32640) >> 15;
	s->ap[1] = g722_sat(wd1 + wd2);
	wd3 = g722_sat(15360 - s->ap[2]);
	if (s->ap[1] > wd3) s->ap[1] = wd3; else if (s->ap[1] < -wd3) s->ap[1] = -wd3;
	wd1 = (d == 0) ? 0 : 128;                     /* UPZERO */
	s->sg[0] = d >> 15;
	for (i = 1; i < 7; i++) {
		s->sg[i] = s->d[i] >> 15;
		wd2 = (s->sg[i] == s->sg[0]) ? wd1 : -wd1;
		wd3 = (s->b[i] * 32640) >> 15;
		s->bp[i] = g722_sat(wd2 + wd3);
	}
	for (i = 6; i > 0; i--) { s->d[i] = s->d[i - 1]; s->b[i] = s->bp[i]; }   /* DELAYA */
	for (i = 2; i > 0; i--) { s->r[i] = s->r[i - 1]; s->p[i] = s->p[i - 1]; s->a[i] = s->ap[i]; }
	wd1 = g722_sat(s->r[1] + s->r[1]);            /* FILTEP */
	wd1 = (s->a[1] * wd1) >> 15;
	wd2 = g722_sat(s->r[2] + s->r[2]);
	wd2 = (s->a[2] * wd2) >> 15;
	s->sp = g722_sat(wd1 + wd2);
	s->sz = 0;                                    /* FILTEZ */
	for (i = 6; i > 0; i--) {
		wd1 = g722_sat(s->d[i] + s->d[i]);
		s->sz += (s->b[i] * wd1) >> 15;
	}
	s->sz = g722_sat(s->sz);
	s->s = g722_sat(s->sp + s->sz);               /* PREDIC */
}

static void g722_enc_init(struct g722_enc *s)
{
	memset(s, 0, sizeof(*s));
	s->band[0].det = 32;
	s->band[1].det = 8;
}

/* n samples (even) at 16 kHz -> n/2 bytes */
static int g722_encode(struct g722_enc *s, uint8_t *out, const int16_t *amp, int n)
{
	static const int q6[32] = { 0, 35, 72, 110, 150, 190, 233, 276, 323, 370, 422, 473, 530, 587, 650, 714,
		786, 858, 940, 1023, 1121, 1219, 1339, 1458, 1612, 1765, 1980, 2195, 2557, 2919, 0, 0 };
	static const int iln[32] = { 0, 63, 62, 31, 30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19,
		18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 0 };
	static const int ilp[32] = { 0, 61, 60, 59, 58, 57, 56, 55, 54, 53, 52, 51, 50, 49, 48, 47,
		46, 45, 44, 43, 42, 41, 40, 39, 38, 37, 36, 35, 34, 33, 32, 0 };
	static const int wl[8] = { -60, -30, 58, 172, 334, 538, 1198, 3042 };
	static const int rl42[16] = { 0, 7, 6, 5, 4, 3, 2, 1, 7, 6, 5, 4, 3, 2, 1, 0 };
	static const int ilb[32] = { 2048, 2093, 2139, 2186, 2233, 2282, 2332, 2383, 2435, 2489, 2543, 2599,
		2656, 2714, 2774, 2834, 2896, 2960, 3025, 3091, 3158, 3228, 3298, 3371, 3444, 3520, 3597, 3676,
		3756, 3838, 3922, 4008 };
	static const int qm4[16] = { 0, -20456, -12896, -8968, -6288, -4240, -2584, -1200,
		20456, 12896, 8968, 6288, 4240, 2584, 1200, 0 };
	static const int qm2[4] = { -7408, -1616, 7408, 1616 };
	static const int qmf[12] = { 3, -11, 12, 32, -210, 951, 3876, -805, 362, -156, 53, -11 };
	static const int ihn[3] = { 0, 1, 0 }, ihp[3] = { 0, 3, 2 }, wh[3] = { 0, -214, 798 }, rh2[4] = { 2, 1, 2, 1 };
	int j, i, bytes = 0;

	for (j = 0; j + 1 < n; ) {
		int sumeven = 0, sumodd = 0, xlow, xhigh, el, eh, wd, wd1, wd2, wd3, ilow, ihigh, ril, il4, dlow, dhigh, mih, ih2;
		for (i = 0; i < 22; i++) s->x[i] = s->x[i + 2];   /* transmit QMF */
		s->x[22] = amp[j++];
		s->x[23] = amp[j++];
		for (i = 0; i < 12; i++) {
			sumodd += s->x[2 * i] * qmf[i];
			sumeven += s->x[2 * i + 1] * qmf[11 - i];
		}
		xlow = (sumeven + sumodd) >> 14;
		xhigh = (sumeven - sumodd) >> 14;

		el = g722_sat(xlow - s->band[0].s);              /* lower band */
		wd = (el >= 0) ? el : -(el + 1);
		for (i = 1; i < 30; i++) {
			wd1 = (q6[i] * s->band[0].det) >> 12;
			if (wd < wd1) break;
		}
		ilow = (el < 0) ? iln[i] : ilp[i];
		ril = ilow >> 2;
		wd2 = qm4[ril];
		dlow = (s->band[0].det * wd2) >> 15;
		il4 = rl42[ril];
		wd = (s->band[0].nb * 127) >> 7;
		s->band[0].nb = wd + wl[il4];
		if (s->band[0].nb < 0) s->band[0].nb = 0; else if (s->band[0].nb > 18432) s->band[0].nb = 18432;
		wd1 = (s->band[0].nb >> 6) & 31;
		wd2 = 8 - (s->band[0].nb >> 11);
		wd3 = (wd2 < 0) ? (ilb[wd1] << -wd2) : (ilb[wd1] >> wd2);
		s->band[0].det = wd3 << 2;
		g722_block4(&s->band[0], dlow);

		eh = g722_sat(xhigh - s->band[1].s);             /* higher band */
		wd = (eh >= 0) ? eh : -(eh + 1);
		wd1 = (564 * s->band[1].det) >> 12;
		mih = (wd >= wd1) ? 2 : 1;
		ihigh = (eh < 0) ? ihn[mih] : ihp[mih];
		wd2 = qm2[ihigh];
		dhigh = (s->band[1].det * wd2) >> 15;
		ih2 = rh2[ihigh];
		wd = (s->band[1].nb * 127) >> 7;
		s->band[1].nb = wd + wh[ih2];
		if (s->band[1].nb < 0) s->band[1].nb = 0; else if (s->band[1].nb > 22528) s->band[1].nb = 22528;
		wd1 = (s->band[1].nb >> 6) & 31;
		wd2 = 10 - (s->band[1].nb >> 11);
		wd3 = (wd2 < 0) ? (ilb[wd1] << -wd2) : (ilb[wd1] >> wd2);
		s->band[1].det = wd3 << 2;
		g722_block4(&s->band[1], dhigh);

		out[bytes++] = (uint8_t)((ihigh << 6) | ilow);
	}
	return bytes;
}
#endif
