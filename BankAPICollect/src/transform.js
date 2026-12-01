// Converts Up transactions into Actual Budget import format.
// The transfer / Round Up / Cover / Forward / cashback rules are the same as
// the original importer; they are just shared now instead of duplicated.

const formatters = new Map();

/** Returns YYYY-MM-DD for a transaction in the configured timezone (or legacy UTC offset). */
function formatDate(attributes, settings = {}) {
    const date = new Date(attributes.settledAt || attributes.createdAt);
    const tz = settings.timezone;
    if (tz) {
        try {
            let fmt = formatters.get(tz);
            if (!fmt) {
                fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
                formatters.set(tz, fmt);
            }
            return fmt.format(date); // en-CA gives YYYY-MM-DD
        } catch {
            // invalid timezone - fall through to offset
        }
    }
    const offset = parseInt(settings.utcOffset || 0, 10);
    date.setHours(date.getHours() + offset);
    return date.toISOString().split('T')[0];
}

function cents(value) {
    return Math.round(parseFloat(value) * 100);
}

/**
 * @param {object[]} transactions   Up transactions for ONE Up account
 * @param {string}   actualAccountId Actual account they import into
 * @param {object}   mapping        { upAccountId: actualAccountId }
 * @param {object[]} payees         Actual payees (to find transfer payees)
 * @param {object}   settings       timezone / utcOffset
 */
function toActualTransactions(transactions, actualAccountId, mapping, payees, settings) {
    return transactions.flatMap(transaction => {
        const attrs = transaction.attributes;
        const date = formatDate(attrs, settings);
        const cleared = attrs.status === 'SETTLED';

        // Transfers between two mapped accounts become proper Actual transfers.
        const transferData = transaction.relationships?.transferAccount?.data;
        if (transferData) {
            const actualTransferAccountId = mapping[transferData.id];
            if (actualTransferAccountId) {
                const targetPayee = payees.find(p => p.transfer_acct === actualTransferAccountId);
                if (targetPayee) {
                    const tx = {
                        account: actualAccountId,
                        date,
                        amount: cents(attrs.amount.value),
                        payee: targetPayee.id,
                        payee_name: attrs.description || 'Unknown',
                        imported_id: transaction.id,
                        cleared,
                    };
                    const description = attrs.description || '';
                    if (attrs.amount.value > 0) {
                        if (description === 'Round Up') {
                            tx.notes = 'Round Up';
                            tx.imported_id = `${transaction.id}-roundup`;
                            tx.payee_name = 'Round Up';
                        }
                        if (description.startsWith('Cover')) {
                            tx.notes = description.replace('from', '-');
                        }
                    }
                    if (attrs.amount.value < 0 && description.startsWith('Forward')) {
                        tx.notes = description.replace('to', '-');
                    }
                    return [tx];
                }
                console.warn(`No transfer payee found for Actual account ${actualTransferAccountId}`);
            } else {
                console.warn(`Transfer account ${transferData.id} is not mapped - importing as a normal transaction`);
            }
        }

        const tx = {
            account: actualAccountId,
            date,
            amount: cents(attrs.amount.value),
            payee_name: attrs.description || 'Unknown',
            imported_id: transaction.id,
            cleared,
        };

        // Perk Up / Happy Hour cashback becomes its own transaction.
        if (attrs.cashback) {
            return [tx, {
                account: actualAccountId,
                date,
                amount: cents(attrs.cashback.amount.value),
                payee_name: attrs.cashback.description || 'Unknown',
                imported_id: `${transaction.id}-cashback`,
                cleared,
            }];
        }
        return [tx];
    });
}

module.exports = { formatDate, toActualTransactions };
