from app.scoring.aggregator import aggregate, verdict_for
from app.scoring.calibration import Calibration
from app.jurors.base import JurorVote


def cal(higher=True):
    return Calibration(tuple(float(i) for i in range(101)), higher, 101, "test")


def test_percentile_interpolates():
    assert cal().percentile(42.5) == 42.5
    assert cal().percentile(-5) == 0.0
    assert cal().percentile(500) == 100.0


def test_percentile_lower_is_ai():
    assert cal(higher=False).percentile(20) == 80.0


def test_bands_general():
    assert [verdict_for(s, "general") for s in (44, 45, 55, 80)] == \
        ["human", "uncertain", "likely_ai", "high_confidence_ai"]


def test_l2_profile_is_more_lenient():
    assert verdict_for(60, "general") == "likely_ai"
    assert verdict_for(60, "l2") == "uncertain"


def test_short_text_guard():
    votes = [JurorVote("a", "ok", 1.0, 90, 1.0)]
    agg = aggregate(votes, "general", word_count=50, min_words=80)
    assert agg.verdict == "insufficient_text" and agg.overall_score is None


def test_weighted_mean_and_confidence():
    votes = [JurorVote("a", "ok", 0, 80, 2.0), JurorVote("b", "ok", 0, 70, 1.0),
             JurorVote("c", "ok", 0, 75, 1.0), JurorVote("d", "error")]
    agg = aggregate(votes, "general", word_count=400, min_words=80)
    assert agg.overall_score == 76.2
    assert agg.verdict == "likely_ai" and agg.confidence == "high"
