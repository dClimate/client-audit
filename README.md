# dClimate client audit

Run the JavaScript and Python clients against identical inputs. The offline suite compares each client with an explicit expected result. The live suite checks that the two clients read the same values from a real dataset.

## Setup

Check out `client-audit`, `dclimate-client-js` and `dclimate-client-py` side by side. Use Node.js 22 or later, Yarn 1, Python 3.12 and uv. Run these commands from `client-audit`.

```sh
(cd ../dclimate-client-js && yarn install --frozen-lockfile && yarn build)
(cd ../dclimate-client-py && uv sync --locked --extra dev --extra testing)
yarn install --frozen-lockfile
```

Rebuild JavaScript after switching branches or changing source. The runners import the build in the sibling checkout and the Python source there, so they exercise the revisions on disk.

## Running

| Command | Coverage |
| --- | --- |
| `yarn compare` | Run offline checks first, then the live ERA5 case if they pass. Both client sync workflows call this command. |
| `yarn compare:offline` | Run only the deterministic checks. No gateway or credentials are needed after setup. |
| `node index.js` | Run the live sample only. |
| `node index.js cases/my.json` | Run a custom set of live cases. |

A mismatch or an unexpected exception exits nonzero. Each offline failure names the case and the client that disagreed with the expectation. An empty offline suite also fails.

## Offline cases

[`cases/contracts.js`](cases/contracts.js) constructs small inputs and declares the expected values or error for each case. Both runners receive the same catalog bytes, Zarr metadata or labeled arrays. The Python process receives just the inputs. The JavaScript runner compares both outputs with the expected result, so two clients making the same mistake still fail.

| Area | Expected behavior |
| --- | --- |
| Catalog | Combine dataset declarations and resolve the intended variant. An explicit variant still wins. |
| Document verification | Accept a correct document with a query. Reject changed content for a bare CID or one followed by a slash, query or fragment. |
| Coordinate memory | Reject unbounded strings and bytes under a finite budget. Check a fixed-width coordinate on either side of the budget. |
| Spatial selection | Count all times at the nearest-cell limit, reject an outside polygon, wrap longitude, and preserve paired point order. |
| Time | Include both endpoints, convert timezone offsets, and preserve descending order. |
| Concatenation | Accept equivalent labels stored at different precisions and reject a shift by one grid cell. |

The tests replace gateway responses in memory. The clients perform the actual catalog resolution, verification and data selection. The coordinate and concatenation checks use lower-level client functions to avoid fetching data. Keep those adapters in `contracts.js` and `contracts.py` in sync when the clients move those functions.

To add a case, give it a name, an operation, a small input and an independently determined result in `buildCases()`. Include a successful boundary case alongside a rejection. Compare exact ordered values or a specific error category. Avoid accepting an arbitrary thrown error as evidence of correct rejection.

## Live cases

[`cases/sample-cases.json`](cases/sample-cases.json) requests one ERA5 temperature point from midnight through the next midnight, inclusive. The test requires 25 numeric readings per client and compares every position within the configured tolerance. The statistics and first five values in the console are a preview.

A live case supplies a dataset `request`, an optional `selection.point` followed by `selection.timeRange`, and an optional `variable`. If unavailable, the runners fall back to the first data variable. They check the selected variable name and compare common metadata fields where both sides supply them. Use `expectedCount` to assert the number of numeric readings and `tolerance` for the maximum absolute difference (default `1e-6`). The live test needs access to a catalog and data gateway.
