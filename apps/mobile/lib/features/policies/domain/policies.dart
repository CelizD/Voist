class PolicySection {
  const PolicySection(this.id, this.title, this.body);
  final String id;
  final String title;
  final String body;
}

class CommunityPolicies {
  const CommunityPolicies(this.version, this.sections, this.minAge);

  factory CommunityPolicies.fromJson(Map<String, dynamic> j) =>
      CommunityPolicies(
        j['version'] as String? ?? '',
        [
          for (final s in (j['sections'] as List? ?? []))
            PolicySection(
              (s as Map)['id'] as String,
              s['title'] as String,
              s['body'] as String,
            ),
        ],
        j['minAge'] as int? ?? 13,
      );

  final String version;
  final List<PolicySection> sections;
  final int minAge;
}

abstract class PoliciesRepository {
  Future<CommunityPolicies> community();
}
