@url:http://127.0.0.1:4791/visibility.html
Feature: What paints nothing is not present

  Scenario: What cannot be seen, and what can
    Then I should not see "Opacity zero button"
    And I should not see "Inside a faded block"
    And I should not see "Visibility hidden button"
    And I should not see "Display none button"
    And I should see "Half transparent"
    And I should see "Shown twice"
    And I should see "Fades in later"
    And I should see the "Styled box" checkbox
    And I should not see "Transparent words"
    And I should not see "Zero size words"
    And I should see "Sized again"
    And I should see "Gradient words"
    When I check the "Labelled box" checkbox
    Then the "Labelled box" checkbox should be checked
