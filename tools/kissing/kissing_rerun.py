"""Exact kissing-configuration checks with integer vectors.

A set V of nonzero integer vectors, all of squared length L, is a kissing configuration
when every pair u != v has u.v <= L/2 (angle at least 60 degrees). Everything here is
integer arithmetic (numpy int64; every value stays far below 2^63), and the dimension
is the exact rank of V over the rationals (fraction-free Gaussian elimination).
"""
import itertools, json, hashlib, sys
import numpy as np


def bareiss_rank(M):
    """Exact rank of an integer matrix (fraction-free Gaussian elimination, Python ints)."""
    M = [[int(x) for x in r] for r in M]
    n, m = len(M), len(M[0]); r, prev = 0, 1
    for c in range(m):
        p = next((i for i in range(r, n) if M[i][c] != 0), None)
        if p is None: continue
        M[r], M[p] = M[p], M[r]
        for i in range(r + 1, n):
            M[i] = [(M[r][c] * M[i][j] - M[i][c] * M[r][j]) // prev for j in range(m)]
        prev = M[r][c]; r += 1
    return r

def max_offdiag(V):
    """Largest u.v over pairs u != v. Small sets: int64. Large sets: float32 BLAS, which is exact here
    because every entry is at most 4 in absolute value, so every partial sum is an integer below 2^24."""
    n = len(V)
    if n <= 20000:
        worst = -10**18
        for i in range(0, n, 2048):
            G = V[i:i + 2048] @ V.T
            G[np.arange(G.shape[0]), np.arange(i, i + G.shape[0])] = -10**18
            worst = max(worst, int(G.max()))
        return worst
    assert int(np.abs(V).max()) * int(np.abs(V).max()) * V.shape[1] < 2**24
    F = V.astype(np.float32); worst = -1e30
    for i in range(0, n, 1024):
        G = F[i:i + 1024] @ F.T
        G[np.arange(G.shape[0]), np.arange(i, i + G.shape[0])] = -1e30
        worst = max(worst, float(G.max()))
    return int(worst)

def check(V):
    V = np.asarray(V, dtype=np.int64)
    n = len(V)
    norms = np.einsum("ij,ij->i", V, V)
    L = int(norms[0])
    assert (norms == L).all(), "not all the same length"
    assert len({tuple(v) for v in V.tolist()}) == n, "duplicate vectors"
    worst = max_offdiag(V)
    ok = 2 * worst <= L
    dim = bareiss_rank((V.T @ V).tolist())
    sha = hashlib.sha256(np.ascontiguousarray(V[np.lexsort(V.T[::-1])]).astype("<i8").tobytes()).hexdigest()
    return {"vectors": n, "squared_length": L, "max_inner_product": worst, "kissing_ok": bool(ok), "dimension": dim,
            "ambient": int(V.shape[1]), "sha256_sorted": sha}

def perms_signs(pattern):
    out = set()
    for p in set(itertools.permutations(pattern)):
        nz = [i for i, x in enumerate(p) if x]
        for s in itertools.product((1, -1), repeat=len(nz)):
            v = list(p)
            for i, sg in zip(nz, s): v[i] *= sg
            out.add(tuple(v))
    return sorted(out)

def Dn(n):
    """Roots of D_n: (+-1, +-1, 0, ..., 0) in every pair of places, 2n(n-1) vectors."""
    out = []
    for i, j in itertools.combinations(range(n), 2):
        for a, b in itertools.product((1, -1), repeat=2):
            v = [0] * n; v[i], v[j] = a, b; out.append(tuple(v))
    return out

def E8():
    a = [tuple(2 * x for x in v) for v in Dn(8)]                       # (±2,±2,0^6): 112
    b = [s for s in itertools.product((1, -1), repeat=8) if s.count(-1) % 2 == 0]   # (±1)^8 even minus: 128
    return a + b                                                         # squared length 8

def A2():   # hexagonal, in the plane x+y+z=0
    return [v for v in perms_signs((1, 1, 0)) if sum(v) == 0]

def orth(V, W):
    W = np.asarray(W, np.int64)
    return [v for v in V if not (np.asarray(v, np.int64) @ W.T).any()]

def BW16():
    # Reed-Muller RM(1,4): affine functions on F_2^4; weight-8 words
    pts = list(itertools.product((0, 1), repeat=4))
    words = set()
    for a in itertools.product((0, 1), repeat=4):
        for c in (0, 1):
            w = tuple((sum(x * y for x, y in zip(a, p)) + c) % 2 for p in pts)
            if sum(w) == 8: words.add(w)
    assert len(words) == 30
    V = [tuple(2 * x for x in v) for v in Dn(16)]                       # (±2,±2,0^14): 480
    for w in words:
        idx = [i for i in range(16) if w[i]]
        for s in itertools.product((1, -1), repeat=8):
            if s.count(-1) % 2: continue
            v = [0] * 16
            for i, sg in zip(idx, s): v[i] = sg
            V.append(tuple(v))
    return V                                                             # squared length 8

def golay24():
    """Extended binary Golay code: span of the cyclic shifts of a quadratic-residue pattern mod 23, plus parity.
    Tries the residue and non-residue patterns and keeps the one that gives dimension 12, minimum weight 8."""
    Q = {(x * x) % 23 for x in range(1, 23)}
    for base in (Q | {0}, set(range(1, 23)) - Q | {0}, Q, set(range(1, 23)) - Q):
        rows = []
        for k in range(23):
            v = [0] * 23
            for q in base: v[(q + k) % 23] = 1
            rows.append(v + [sum(v) % 2])
        # row-reduce over F2
        B = []
        for r in rows:
            r = r[:]
            for b in B:
                piv = b.index(1)
                if r[piv]: r = [x ^ y for x, y in zip(r, b)]
            if any(r): B.append(r)
        if len(B) != 12: continue
        words = set()
        for mask in range(4096):
            w = [0] * 24
            for i in range(12):
                if mask >> i & 1: w = [x ^ y for x, y in zip(w, B[i])]
            words.add(tuple(w))
        if min(sum(w) for w in words if any(w)) == 8: return sorted(words)
    raise SystemExit("no Golay code found")

def leech_min():
    """Leech lattice minimal vectors in the usual coordinates scaled by sqrt 8 (squared length 32)."""
    G = golay24()
    octads = [w for w in G if sum(w) == 8]
    assert len(octads) == 759
    V = []
    for o in octads:
        idx = [i for i in range(24) if o[i]]
        for s in itertools.product((2, -2), repeat=8):
            if s.count(-2) % 2: continue
            v = [0] * 24
            for i, x in zip(idx, s): v[i] = x
            V.append(v)
    for c in G:
        for i in range(24):
            v = [1] * 24; v[i] = -3
            V.append([-x if c[j] else x for j, x in enumerate(v)])
    V += [[4 * x for x in v] for v in Dn(24)]
    return V

if __name__ == "__main__":
    res = {}
    import time; t0 = time.time()
    res[1] = check([(1,), (-1,)])
    res[2] = check(A2())
    for n in (3, 4, 5): res[n] = check(Dn(n))
    e8 = E8()
    r = [v for v in e8 if v[:2] == (2, 2)][0]                            # one root
    e7 = orth(e8, [r]); res[7] = check(e7)
    s = [v for v in e8 if int(np.dot(v, r)) == -4][0]                   # root at 120 degrees: r, s span A2
    res[6] = check(orth(e8, [r, s]))
    res[8] = check(e8)
    bw = BW16(); res[16] = check(bw)
    if "--leech" in sys.argv: res[24] = check(leech_min())
    print(f"seconds {time.time()-t0:.1f}", file=sys.stderr)
    print(json.dumps({str(d): res[d] for d in sorted(res)}, indent=1))
