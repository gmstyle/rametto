use crate::LogCursor;

/// Default number of commits returned per log page.
pub const DEFAULT_LOG_LIMIT: u32 = 50;
/// Maximum number of commits returned per log page.
pub const MAX_LOG_LIMIT: u32 = 200;

/// Summary metadata for a commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitSummary {
    /// Full commit object id.
    pub oid: String,
    /// Abbreviated commit id used by the UI.
    pub short_oid: String,
    /// Parent commit ids in parent order.
    pub parent_oids: Vec<String>,
    /// First line of the commit message.
    pub summary: String,
    /// Full commit message.
    pub message: String,
    /// Author display name.
    pub author_name: String,
    /// Author email.
    pub author_email: String,
    /// Author timestamp in Unix seconds.
    pub authored_at: i64,
    /// Committer timestamp in Unix seconds.
    pub committed_at: i64,
}

/// Graph geometry for one commit row.
///
/// Lanes are zero-based and computed incrementally from the cursor frontier so
/// consecutive pages render with stable geometry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GraphGeometry {
    /// Zero-based lane assigned to the commit itself.
    pub lane: u32,
    /// Number of lanes needed to draw this row.
    pub lane_count: u32,
    /// Active lanes entering the row from above.
    pub lanes_before: Vec<u32>,
    /// Active lanes leaving the row below.
    pub lanes_after: Vec<u32>,
    /// Lane each parent continues in, in parent order.
    pub parent_lanes: Vec<u32>,
}

/// One commit row with its assigned graph lane and geometry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogRow {
    /// Commit metadata.
    pub commit: CommitSummary,
    /// Zero-based lane assigned to this commit.
    pub lane: u32,
    /// Lane geometry used by the graph renderer.
    pub graph: GraphGeometry,
}

/// Paginated commit log response.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogPage {
    /// Rows in this page in commit-time order.
    pub commits: Vec<LogRow>,
    /// Cursor for the next page, or `None` at the end of history.
    pub next_cursor: Option<LogCursor>,
}

/// Validated query parameters for reading a log page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogQuery {
    /// Cursor from a previous page, or the start cursor.
    pub cursor: LogCursor,
    /// Requested page size, clamped to [`MAX_LOG_LIMIT`].
    pub limit: u32,
}

impl LogQuery {
    /// Builds a query with the default cursor and page size.
    #[must_use]
    pub fn first() -> Self {
        Self {
            cursor: LogCursor::start(),
            limit: DEFAULT_LOG_LIMIT,
        }
    }

    /// Returns the effective page size clamped to the allowed range.
    #[must_use]
    pub fn effective_limit(&self) -> u32 {
        self.limit.clamp(1, MAX_LOG_LIMIT)
    }
}

/// Lane assignment and geometry returned for one commit row.
pub(crate) struct LaneAssignment {
    pub lane: u32,
    pub graph: GraphGeometry,
}

/// Assigns the next commit to a lane and advances the open-lane frontier.
///
/// This is shared by both engines so pagination produces identical lanes and
/// graph geometry.
pub(crate) fn assign_lane(
    lanes: &mut Vec<Option<String>>,
    oid: &str,
    parents: &[String],
) -> LaneAssignment {
    let lanes_before = active_lanes(lanes);
    let primary = match lanes.iter().position(|lane| lane.as_deref() == Some(oid)) {
        Some(index) => index,
        None => match lanes.iter().position(Option::is_none) {
            Some(index) => index,
            None => {
                lanes.push(None);
                lanes.len().saturating_sub(1)
            }
        },
    };

    for (index, lane) in lanes.iter_mut().enumerate() {
        if index != primary && lane.as_deref() == Some(oid) {
            *lane = None;
        }
    }

    if let Some(first_parent) = parents.first() {
        lanes[primary] = Some(first_parent.clone());
    } else if let Some(slot) = lanes.get_mut(primary) {
        *slot = None;
    }

    for parent in parents.iter().skip(1) {
        if lanes
            .iter()
            .any(|lane| lane.as_deref() == Some(parent.as_str()))
        {
            continue;
        }
        if let Some(free) = lanes.iter().position(Option::is_none) {
            if let Some(slot) = lanes.get_mut(free) {
                *slot = Some(parent.clone());
            }
        } else {
            lanes.push(Some(parent.clone()));
        }
    }

    let lanes_after = active_lanes(lanes);
    let parent_lanes = parents
        .iter()
        .filter_map(|parent| {
            lanes
                .iter()
                .position(|lane| lane.as_deref() == Some(parent.as_str()))
                .map(|index| index as u32)
        })
        .collect::<Vec<_>>();
    let lane = primary as u32;
    let lane_count = lanes_before
        .iter()
        .chain(lanes_after.iter())
        .chain(parent_lanes.iter())
        .copied()
        .chain(std::iter::once(lane))
        .max()
        .map_or(0, |highest| highest + 1);

    LaneAssignment {
        lane,
        graph: GraphGeometry {
            lane,
            lane_count,
            lanes_before,
            lanes_after,
            parent_lanes,
        },
    }
}

fn active_lanes(lanes: &[Option<String>]) -> Vec<u32> {
    lanes
        .iter()
        .enumerate()
        .filter_map(|(index, lane)| lane.as_ref().map(|_| index as u32))
        .collect()
}
