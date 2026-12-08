package com.pocket.financetracker;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Currency;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Pure text interpretation. No access to notifications, files, or the purchase database. */
public final class PurchaseNotificationParser {
    private static final String CODE = "EUR|USD|GBP|PLN|RUB|CHF|CAD|AUD|SEK|NOK|DKK|CZK|HUF|RON|BGN|TRY|UAH|JPY|CNY|INR|BRL|NZD|SGD|HKD";
    private static final String UNIT = "(?:€|£|₽|\\$|(?<![A-Za-z])(?:" + CODE + ")(?![A-Za-z]))";
    private static final String NUMBER = "[0-9]+(?:[., ][0-9]+)*";
    private static final Pattern MONEY = Pattern.compile("(" + UNIT + ")\\s*([+-]?" + NUMBER + ")|([+-]?" + NUMBER + ")\\s*(" + UNIT + ")", Pattern.CASE_INSENSITIVE);
    private static final Pattern EXCLUDED_CARD = Pattern.compile("\\bPaysera\\s+Visa\\s+Card\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern NON_PURCHASE = Pattern.compile("\\b(declined|failed|cancelled|canceled|refunded?|refunds|reversed|reversal|cashback|verification|one.time (?:code|password)|OTP)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern UNCERTAIN = Pattern.compile("\\b(pending|pre.?authori[sz](?:ation|ed)|hold|balance|available)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern AT_MERCHANT = Pattern.compile("(?:^|\\b)(?:at|to)\\s+(.+)$", Pattern.CASE_INSENSITIVE);
    private static final Pattern SWEDBANK_HEADING = Pattern.compile("^Notification from Swedbank ", Pattern.CASE_INSENSITIVE);
    private static final Pattern SWEDBANK_OUTGOING = Pattern.compile("^(" + NUMBER + ") EUR has been sent to (.+)$", Pattern.CASE_INSENSITIVE);
    private static final Pattern SWEDBANK_INCOMING = Pattern.compile("^(" + NUMBER + ") EUR received from (.+)$", Pattern.CASE_INSENSITIVE);
    private static final Pattern SWEDBANK_PAID_AT = Pattern.compile(
        "(?<![\\p{L}\\p{N}.,+-])([+-]?" + NUMBER + ") EUR paid at (.+)$", Pattern.CASE_INSENSITIVE);
    private static final String SEB_HEADING = "Nauja operacija";
    private static final String SEB_RESERVATION_HEADING = "Nauja rezervacija";
    private static final Pattern SEB_RESERVATION = Pattern.compile("^Jūs\\s+sumokėjote\\s+("
        + NUMBER + ")\\s+(EUR)\\s+(.+)$", Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    private static final String SEB_SALARY_SENDER = "SKANDINAVISKA ENSKILDA BANKEN";
    private static final Pattern SEB_SALARY = Pattern.compile("^" + SEB_SALARY_SENDER
        + "\\s+pervedė\\s+([+-]?" + NUMBER + ")\\s+EUR\\.?$", Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    private static final Pattern SEB_OUTGOING = Pattern.compile("^Pervedėte\\s+(" + NUMBER + ")\\s+(" + CODE + ")\\s+(.+)$", Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    private static final Pattern SEB_PURPOSE = Pattern.compile("\\s+Paskirtis\\s*:.*$", Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    private static final Pattern GENERIC = Pattern.compile("(?i)^(?:google (?:wallet|pay)|wallet|payment|purchase|transaction|notification|you (?:paid|spent)|(?:payment|purchase|transaction) (?:successful|approved|complete|completed)|paid|spent|tap\\b.*|view\\b.*|.*(?:ending (?:in )?|[•*]{2,})\\d{2,4})[.!:]?$");

    public static final class Result {
        public final String status, reason, currency, merchant, category;
        public final Long cents;
        private Result(String status, String reason, Long cents, String currency, String merchant) {
            this(status, reason, cents, currency, merchant, null);
        }
        private Result(String status, String reason, Long cents, String currency, String merchant, String category) {
            this.status = status; this.reason = reason; this.cents = cents; this.currency = currency; this.merchant = merchant;
            this.category = category;
        }
    }

    private static Result review(String reason) { return new Result("needs_review", reason, null, null, null); }

    private static String normalize(String value) {
        if (value == null) return "";
        return value.replaceAll("[\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]", "")
            .replace('\u00a0', ' ').replace('\u202f', ' ').replaceAll("\\s+", " ").trim();
    }

    private static String currency(String unit) {
        if (unit.equals("€")) return "EUR";
        if (unit.equals("£")) return "GBP";
        if (unit.equals("₽")) return "RUB";
        return unit.toUpperCase(Locale.ROOT);
    }

    /** Accept decimal cents and validated thousands grouping; never guess 1,234. */
    private static Long cents(String amount) {
        if (amount.startsWith("-") || amount.startsWith("+")) return null;
        String integer = amount, fraction = "";
        int dot = amount.lastIndexOf('.'), comma = amount.lastIndexOf(',');
        int separator = Math.max(dot, comma);
        if (separator >= 0) {
            String tail = amount.substring(separator + 1);
            if (tail.length() < 1 || tail.length() > 2 || !tail.matches("[0-9]+")) return null;
            fraction = tail;
            integer = amount.substring(0, separator);
            char decimal = amount.charAt(separator);
            if (integer.indexOf(decimal) >= 0) return null;
        }
        if (!integer.matches("[0-9]+") && !integer.matches("[0-9]{1,3}(?: [0-9]{3})+")
            && !integer.matches("[0-9]{1,3}(?:,[0-9]{3})+") && !integer.matches("[0-9]{1,3}(?:\\.[0-9]{3})+")) return null;
        try {
            long value = new BigDecimal(integer.replaceAll("[ ,.]", "") + (fraction.isEmpty() ? "" : "." + fraction)).movePointRight(2).longValueExact();
            return value > 0 && value <= 99999999999L ? value : null;
        } catch (ArithmeticException | NumberFormatException invalid) { return null; }
    }

    private static String merchant(String candidate) {
        candidate = candidate.replaceFirst("(?i)\\s+(?:using your|with your|with card|on card|card ending)\\b.*$", "")
            .replaceFirst("(?i)\\s+(?:on \\d{4}-\\d{2}-\\d{2}|tap to|view details)\\b.*$", "")
            .replaceAll("^[\\s:•|–—-]+|[\\s:•|–—-]+$", "").trim();
        if (candidate.isEmpty() || candidate.length() > 200 || GENERIC.matcher(candidate).matches()
            || Pattern.compile("(?i)^(?:with|using|on card|card ending|you paid|you spent|paid|spent|payment|purchase|transaction)\\b").matcher(candidate).find()
            || !Pattern.compile("\\p{L}").matcher(candidate).find() || MONEY.matcher(candidate).find()) return null;
        return candidate;
    }

    /** SEB Lietuva's Lithuanian outgoing payments and incoming salary notifications. */
    public static Result parseSeb(String title, String text, String bigText, String subText) {
        for (String field : new String[]{title, text, bigText, subText}) {
            if (field != null && field.length() > 10000) return review("text_too_long");
        }
        Set<String> bodies = new LinkedHashSet<>();
        String body = normalize(text), expanded = normalize(bigText);
        if (!body.isEmpty() && (expanded.isEmpty() || !expanded.contains(body))) bodies.add(body);
        if (!expanded.isEmpty()) bodies.add(expanded);
        boolean hasHeading = SEB_HEADING.equalsIgnoreCase(normalize(title));
        boolean hasReservationHeading = SEB_RESERVATION_HEADING.equalsIgnoreCase(normalize(title));
        if (bodies.isEmpty()) return review("missing_text");
        Result payment = null;
        for (String candidate : bodies) {
            boolean candidateHasHeading = hasHeading;
            boolean reservation = hasReservationHeading;
            // Also accept a complete notification supplied as one text field.
            if (candidate.regionMatches(true, 0, SEB_HEADING + " ", 0, SEB_HEADING.length() + 1)) {
                candidate = candidate.substring(SEB_HEADING.length()).trim();
                candidateHasHeading = true;
            } else if (candidate.regionMatches(true, 0, SEB_RESERVATION_HEADING + " ", 0, SEB_RESERVATION_HEADING.length() + 1)) {
                candidate = candidate.substring(SEB_RESERVATION_HEADING.length()).trim();
                reservation = true;
            }
            // Purpose/reference text is metadata, even when it mentions another amount.
            String operation = SEB_PURPOSE.matcher(candidate).replaceFirst("");
            Matcher transaction = SEB_SALARY.matcher(operation);
            if (!transaction.matches()) {
                // Some notifications split the sender into the title.
                transaction = SEB_SALARY.matcher(normalize(title) + " " + operation);
            }
            boolean salary = transaction.matches();
            if (!salary) {
                if (!candidateHasHeading && !reservation) return review("unrecognized_seb_notification");
                String prefix = reservation ? "Jūs sumokėjote " : "Pervedėte ";
                if (!candidate.regionMatches(true, 0, prefix, 0, prefix.length())) {
                    return new Result("ignored", "not_seb_outgoing_payment", null, null, null);
                }
                transaction = (reservation ? SEB_RESERVATION : SEB_OUTGOING).matcher(operation);
                if (!transaction.matches()) return review("invalid_seb_payment");
            }
            Long value = cents(transaction.group(1));
            if (value == null) return review("invalid_or_ambiguous_amount");
            String code = salary ? "EUR" : currency(transaction.group(2));
            if (Currency.getInstance(code).getDefaultFractionDigits() != 2) return review("unsupported_currency_precision");
            String recipient = salary ? SEB_SALARY_SENDER : merchant(transaction.group(3).replaceFirst("\\.$", ""));
            if (recipient == null) return review("missing_merchant");
            String category = salary ? "Salary" : null;
            if (payment != null && (!payment.cents.equals(value) || !payment.currency.equals(code)
                    || !payment.merchant.equals(recipient) || !Objects.equals(payment.category, category))) {
                return review("conflicting_notification_text");
            }
            payment = new Result("parsed", null, value, code, recipient, category);
        }
        return payment;
    }

    /** Swedbank Lietuva's English incoming transfers, outgoing transfers and card payments. */
    public static Result parseSwedbank(String title, String text, String bigText, String subText) {
        for (String field : new String[]{title, text, bigText, subText}) {
            if (field != null && field.length() > 10000) return review("text_too_long");
        }
        String body = SWEDBANK_HEADING.matcher(normalize(text)).replaceFirst("");
        String expanded = SWEDBANK_HEADING.matcher(normalize(bigText)).replaceFirst("");
        boolean bodiesAgree = expanded.startsWith(body) || body.startsWith(expanded);
        String transaction = expanded.length() > body.length() ? expanded : body;
        if (bodiesAgree) {
            Matcher outgoing = SWEDBANK_OUTGOING.matcher(transaction);
            if (outgoing.matches()) return swedbankPayment(outgoing, null);
        } else if (SWEDBANK_OUTGOING.matcher(body).matches() || SWEDBANK_OUTGOING.matcher(expanded).matches()) {
            return review("conflicting_notification_text");
        }

        String[] fields = bodiesAgree
            ? new String[]{normalize(title), transaction, normalize(subText)}
            : new String[]{normalize(title), body, expanded, normalize(subText)};
        Result payment = null;
        for (String field : fields) {
            Matcher incoming = SWEDBANK_INCOMING.matcher(SWEDBANK_HEADING.matcher(field).replaceFirst(""));
            Result candidate;
            if (incoming.matches()) {
                candidate = swedbankPayment(incoming, "Other");
            } else {
                Matcher paidAt = SWEDBANK_PAID_AT.matcher(field);
                if (!paidAt.find()) continue;
                candidate = swedbankPayment(paidAt, null);
            }
            if (!"parsed".equals(candidate.status)) return candidate;
            if (payment != null && (!payment.cents.equals(candidate.cents) || !payment.merchant.equals(candidate.merchant)
                    || !Objects.equals(payment.category, candidate.category))) {
                return review("conflicting_notification_text");
            }
            payment = candidate;
        }
        if (payment == null) {
            if (!bodiesAgree) return review("conflicting_notification_text");
            return new Result("ignored", "not_swedbank_outgoing_payment", null, null, null);
        }
        String all = String.join("\n", fields);
        if (NON_PURCHASE.matcher(all).find()) return new Result("ignored", "non_purchase_message", null, null, null);
        if (UNCERTAIN.matcher(all).find()) return review("uncertain_transaction");
        return payment;
    }

    private static Result swedbankPayment(Matcher transaction, String category) {
        Long value = cents(transaction.group(1));
        if (value == null) return review("invalid_or_ambiguous_amount");
        String vendor = merchant(transaction.group(2).replaceFirst("\\.$", ""));
        if (vendor == null) return review("missing_merchant");
        return new Result("parsed", null, value, "EUR", vendor, category);
    }

    public static Result parse(String title, String text, String bigText, String subText) {
        Set<String> unique = new LinkedHashSet<>();
        for (String field : new String[]{title, text, bigText, subText}) {
            if (field != null && field.length() > 10000) return review("text_too_long");
            String normalized = normalize(field);
            if (!normalized.isEmpty()) unique.add(normalized);
        }
        // Expanded notification text often repeats the shorter body.
        String expanded = normalize(bigText), body = normalize(text);
        if (!body.isEmpty() && !expanded.equals(body) && expanded.contains(body)) unique.remove(body);
        List<String> fields = new ArrayList<>(unique);
        if (fields.isEmpty()) return review("missing_text");
        String all = String.join("\n", fields);
        if (EXCLUDED_CARD.matcher(all).find()) return new Result("ignored", "excluded_paysera_card", null, null, null);
        if (NON_PURCHASE.matcher(all).find()) return new Result("ignored", "non_purchase_message", null, null, null);
        if (UNCERTAIN.matcher(all).find()) return review("uncertain_transaction");

        String amount = null, code = null;
        int matches = 0;
        for (String field : fields) {
            Matcher matcher = MONEY.matcher(field);
            while (matcher.find()) {
                matches++;
                code = currency(matcher.group(1) != null ? matcher.group(1) : matcher.group(4));
                amount = matcher.group(2) != null ? matcher.group(2) : matcher.group(3);
            }
        }
        if (matches == 0) return review("missing_amount_or_currency");
        if (matches > 1) return review("multiple_amounts");
        if (code.equals("$")) return review("ambiguous_currency");
        if (Currency.getInstance(code).getDefaultFractionDigits() != 2) return review("unsupported_currency_precision");
        Long value = cents(amount);
        if (value == null) return review("invalid_or_ambiguous_amount");

        Set<String> candidates = new LinkedHashSet<>();
        for (String field : fields) {
            String withoutAmount = MONEY.matcher(field).replaceAll("").trim();
            Matcher at = AT_MERCHANT.matcher(withoutAmount);
            if (at.find()) {
                String candidate = merchant(at.group(1));
                if (candidate != null) candidates.add(candidate);
            }
        }
        if (candidates.isEmpty()) {
            // Common split layout: merchant title + amount body (or the reverse).
            for (String field : fields) {
                if (field.equals(normalize(subText))) continue; // Subtext is often card/account information.
                String candidate = merchant(MONEY.matcher(field).replaceAll(""));
                if (candidate != null) candidates.add(candidate);
            }
        }
        if (candidates.size() != 1) return new Result("needs_review", candidates.isEmpty() ? "missing_merchant" : "ambiguous_merchant", value, code, null);
        return new Result("parsed", null, value, code, candidates.iterator().next());
    }

    private PurchaseNotificationParser() { }
}
