// KNT-97. "All reviews": every review of the org, newest first, by pages of 50. The dashboard shows
// the last ten; this screen goes on from them.
import type { Handle } from 'remix/component'

import type { ReviewsPage } from '../dashboard/store.ts'
import { pageRoutes as routes } from '../routes.ts'
import { ReviewsTable } from './dashboard.tsx'
import { plural } from './format.ts'
import { Pager } from './pager.tsx'
import { Shell, type PageFrame } from './shell.tsx'

/** The address of a page of the list: the first one has no query. */
export function reviewsHref(page: number): string {
  return page > 1 ? `${routes.reviews.href()}?page=${page}` : routes.reviews.href()
}

export function ReviewsListPage(handle: Handle<{ frame: PageFrame; list: ReviewsPage; now: Date }>) {
  return () => {
    let { frame, list, now } = handle.props
    let org = frame.viewer?.org.name ?? ''
    return (
      <Shell
        frame={frame}
        section="dashboard"
        title="All reviews"
        lead="Every review of the organization, the most recent first."
        before={
          <nav class="crumbs" aria-label="Breadcrumb">
            <a href={routes.home.href()}>Dashboard</a>
            <span aria-hidden="true">/</span>
            <span aria-current="page">All reviews</span>
          </nav>
        }
      >
        {list.reviews.length === 0 ? (
          <div class="empty">
            <p>
              No review yet. Enable a repo in <a href={routes.repos.href()}>Repos</a>, and its next push starts one.
            </p>
          </div>
        ) : (
          <>
            <div class="card dash-recent-card">
              <ReviewsTable reviews={list.reviews} now={now} org={org} caption="All reviews, the most recent first" />
            </div>
            <Pager
              page={list.window.page}
              pages={list.window.pages}
              offset={list.window.offset}
              shown={list.reviews.length}
              matching={list.matching}
              href={reviewsHref}
              label="Pages of the reviews"
              noun={(count) => plural(count, 'review')}
            />
          </>
        )}
      </Shell>
    )
  }
}
